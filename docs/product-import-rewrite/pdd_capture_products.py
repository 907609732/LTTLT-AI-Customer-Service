#!/usr/bin/env python3
"""Export product-list responses already captured by Reqable, without replaying them."""

from __future__ import annotations

import argparse
import base64
import csv
import json
import os
import queue
import random
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit


DEFAULT_MCP_SERVER = Path(r"E:\Reqable\mcp-server.exe")
DEFAULT_ENDPOINT = "/vodka/v2/mms/query/display/mall/goodsList"
SENSITIVE_QUERY_KEYS = {
    "access_token",
    "authorization",
    "cookie",
    "secret",
    "session",
    "sign",
    "ticket",
    "token",
}


class McpClient:
    """Small stdio MCP client for the Reqable server used by this one-off tool."""

    def __init__(self, executable: Path, host: str, port: int | None) -> None:
        command = [str(executable), "--host", host]
        if port is not None:
            command.extend(["--port", str(port)])
        command.extend(["--scope", "all"])
        self.process = subprocess.Popen(
            command,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            bufsize=0,
        )
        self.messages: queue.Queue[dict[str, Any] | None] = queue.Queue()
        self.next_id = 1
        self.reader = threading.Thread(target=self._read_messages, daemon=True)
        self.reader.start()

    def _read_messages(self) -> None:
        """Accept newline-delimited MCP frames and Content-Length framed JSON."""
        assert self.process.stdout is not None
        stream = self.process.stdout
        while True:
            first_line = stream.readline()
            if not first_line:
                self.messages.put(None)
                return
            if first_line.lower().startswith(b"content-length:"):
                headers = [first_line]
                while True:
                    line = stream.readline()
                    if not line or line in (b"\r\n", b"\n"):
                        break
                    headers.append(line)
                length = next(
                    (
                        int(line.split(b":", 1)[1].strip())
                        for line in headers
                        if line.lower().startswith(b"content-length:")
                    ),
                    0,
                )
                payload = stream.read(length) if length else b""
            else:
                payload = first_line.strip()
            if not payload:
                continue
            try:
                message = json.loads(payload.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                continue
            if isinstance(message, dict):
                self.messages.put(message)

    def _send(self, message: dict[str, Any]) -> None:
        assert self.process.stdin is not None
        payload = json.dumps(message, ensure_ascii=False, separators=(",", ":"))
        self.process.stdin.write(payload.encode("utf-8") + b"\n")
        self.process.stdin.flush()

    def request(self, method: str, params: dict[str, Any], timeout: float = 20.0) -> dict[str, Any]:
        request_id = self.next_id
        self.next_id += 1
        self._send({"jsonrpc": "2.0", "id": request_id, "method": method, "params": params})
        deadline = time.monotonic() + timeout
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError(f"MCP request timed out: {method}")
            try:
                message = self.messages.get(timeout=remaining)
            except queue.Empty as error:
                raise TimeoutError(f"MCP request timed out: {method}") from error
            if message is None:
                raise RuntimeError("Reqable MCP server closed its output stream")
            if message.get("id") != request_id:
                continue
            if "error" in message:
                raise RuntimeError(str(message["error"]))
            return message.get("result", {})

    def notify(self, method: str, params: dict[str, Any] | None = None) -> None:
        self._send({"jsonrpc": "2.0", "method": method, "params": params or {}})

    def start(self) -> list[dict[str, Any]]:
        self.request(
            "initialize",
            {
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": {"name": "pdd-capture-export", "version": "1.0.0"},
            },
        )
        self.notify("notifications/initialized")
        result = self.request("tools/list", {})
        tools = result.get("tools", [])
        if not isinstance(tools, list):
            raise RuntimeError("Reqable MCP did not return a tool list")
        return tools

    def call_tool(self, name: str, arguments: dict[str, Any]) -> Any:
        result = self.request("tools/call", {"name": name, "arguments": arguments})
        if result.get("isError"):
            detail = extract_text(result) or json.dumps(result, ensure_ascii=False)[:1000]
            raise RuntimeError(f"Reqable tool failed ({name}): {detail}")
        if "structuredContent" in result:
            return result["structuredContent"]
        text = extract_text(result)
        if text:
            try:
                return json.loads(text)
            except json.JSONDecodeError:
                return text
        return result

    def close(self) -> None:
        """Stop only the MCP child process started by this script."""
        if self.process.poll() is None:
            try:
                self.notify("exit")
            except (BrokenPipeError, OSError):
                pass
            if self.process.stdin is not None:
                self.process.stdin.close()
            try:
                self.process.wait(timeout=2)
            except subprocess.TimeoutExpired:
                self.process.terminate()
                try:
                    self.process.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    self.process.kill()
                    self.process.wait(timeout=2)


def extract_text(result: dict[str, Any]) -> str:
    blocks = result.get("content", [])
    return "\n".join(
        str(block.get("text", ""))
        for block in blocks
        if isinstance(block, dict) and block.get("type") == "text"
    ).strip()


def unwrap_tool_result(result: Any) -> Any:
    """Handle the structured and text forms returned by different MCP versions."""
    if isinstance(result, dict) and "structuredContent" in result:
        return result["structuredContent"]
    if isinstance(result, dict) and isinstance(result.get("content"), list):
        text = extract_text(result)
        if text:
            try:
                return json.loads(text)
            except json.JSONDecodeError:
                return text
    return result


def read_captured_body(body: dict[str, Any] | None) -> str:
    if not body:
        return ""
    encoding = body.get("encoding")
    text = str(body.get("text", ""))
    if encoding == "utf8":
        return text
    if encoding == "base64":
        return base64.b64decode(text).decode("utf-8")
    if encoding == "file":
        path = Path(text).resolve()
        reqable_temp = Path(os.environ.get("APPDATA", str(Path.home() / "AppData" / "Roaming"))) / "Reqable" / "tmp"
        temp_root = reqable_temp.resolve()
        # Reqable stores oversized captured bodies in its temporary directory.
        try:
            path.relative_to(temp_root)
        except ValueError as error:
            raise ValueError("Captured body path is outside Reqable's temporary directory") from error
        if not path.is_file():
            raise FileNotFoundError("Reqable's temporary response file is no longer available")
        return path.read_bytes().decode("utf-8")
    raise ValueError(f"Unsupported captured body encoding: {encoding}")


def safe_url(value: str) -> str:
    parts = urlsplit(value)
    query = [
        (key, "[redacted]" if key.casefold() in SENSITIVE_QUERY_KEYS else item)
        for key, item in parse_qsl(parts.query, keep_blank_values=True)
    ]
    return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(query), parts.fragment))


def sanitize_product(value: Any, key: str = "") -> Any:
    """Keep product fields while masking credential-like URL query values."""
    if isinstance(value, dict):
        return {str(k): sanitize_product(v, str(k)) for k, v in value.items()}
    if isinstance(value, list):
        return [sanitize_product(item, key) for item in value]
    if isinstance(value, str) and ("url" in key.casefold() or "link" in key.casefold()):
        return safe_url(value)
    return value


def collect_links(product: dict[str, Any]) -> list[dict[str, str]]:
    """Collect only URLs actually present in the captured product record."""
    links: list[dict[str, str]] = []

    def visit(value: Any, path: str = "") -> None:
        if isinstance(value, dict):
            for key, child in value.items():
                child_path = f"{path}.{key}" if path else str(key)
                if isinstance(child, str) and ("url" in str(key).casefold() or "link" in str(key).casefold()):
                    if child.startswith(("http://", "https://", "/")):
                        links.append({"field": child_path, "url": safe_url(child)})
                else:
                    visit(child, child_path)
        elif isinstance(value, list):
            for index, child in enumerate(value):
                visit(child, f"{path}[{index}]")

    visit(product)
    return links


def tool_name(tools: list[dict[str, Any]], short_name: str) -> str:
    for item in tools:
        name = str(item.get("name", ""))
        if name == short_name or name.endswith("__" + short_name):
            return name
    raise RuntimeError(f"Reqable MCP is missing tool {short_name}")


def collect_pages(
    client: McpClient | None,
    tools: list[dict[str, Any]],
    delay_min: float,
    delay_max: float,
    capture_records: list[dict[str, Any]] | None = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    if capture_records is None:
        if client is None:
            raise RuntimeError("MCP client is required when no capture manifest is supplied")
        filter_name = tool_name(tools, "capture_live_filter")
        get_name = tool_name(tools, "capture_live_get_by_id")
        matches = unwrap_tool_result(
            client.call_tool(
                filter_name,
                {"filters": [{"type": "keyword", "pattern": DEFAULT_ENDPOINT, "caseSensitive": False, "regex": False}]},
            )
        )
        record_ids = matches.get("items", []) if isinstance(matches, dict) else []
        records_to_read: list[dict[str, Any] | None] = [None] * len(record_ids)
    else:
        record_ids = [record.get("id", index) for index, record in enumerate(capture_records)]
        records_to_read = list(capture_records)
    candidates: list[dict[str, Any]] = []

    for index, record_id in enumerate(record_ids):
        if index:
            time.sleep(random.uniform(delay_min, delay_max))
        record = records_to_read[index]
        if record is None:
            assert client is not None
            get_name = tool_name(tools, "capture_live_get_by_id")
            record = unwrap_tool_result(client.call_tool(get_name, {"id": int(record_id)}))
        if not isinstance(record, dict):
            continue
        request = record.get("request") or {}
        response = record.get("response") or {}
        request_url = str(record.get("url", ""))
        if DEFAULT_ENDPOINT not in request_url:
            continue
        if int(response.get("code") or 0) != 200:
            continue

        request_text = read_captured_body(request.get("body"))
        response_text = read_captured_body(response.get("body"))
        try:
            request_data = json.loads(request_text) if request_text else {}
            response_data = json.loads(response_text)
        except json.JSONDecodeError:
            continue
        result = response_data.get("result") or {}
        rows = result.get("goods_list") or []
        total = result.get("total")
        page = request_data.get("page")
        size = request_data.get("size")
        mall_ids = {str(row.get("mall_id")) for row in rows if isinstance(row, dict) and row.get("mall_id") is not None}
        if len(mall_ids) > 1:
            raise ValueError(f"Capture {record_id} contains products from multiple shops")
        candidates.append(
            {
                "capture_id": int(record_id),
                "page": page,
                "page_size": size,
                "rows": rows,
                "total": total,
                "status": response.get("code"),
                "mall_id": next(iter(mall_ids), None),
                "mall_name": next((str(row.get("mall_name")) for row in rows if isinstance(row, dict) and row.get("mall_name")), None),
            }
        )

    # Use the latest successful shop identity and exclude stale captures from other stores.
    scoped = [candidate for candidate in candidates if candidate.get("mall_id") is not None]
    target = max(scoped, key=lambda candidate: candidate["capture_id"]) if scoped else None
    target_mall_id = target.get("mall_id") if target else None
    selected = [candidate for candidate in candidates if target_mall_id is not None and candidate.get("mall_id") == target_mall_id]
    products: dict[str, dict[str, Any]] = {}
    pages: list[dict[str, Any]] = []
    for candidate in selected:
        pages.append(
            {
                "capture_id": candidate["capture_id"],
                "page": candidate["page"],
                "page_size": candidate["page_size"],
                "returned": len(candidate["rows"]),
                "total": candidate["total"],
                "status": candidate["status"],
                "mall_id": candidate["mall_id"],
            }
        )
        for product in candidate["rows"]:
            if not isinstance(product, dict) or product.get("id") is None:
                continue
            product_id = str(product["id"])
            # A 100-row response supersedes older copies of the same product.
            products[product_id] = sanitize_product(product)

    return list(products.values()), pages


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--server", type=Path, default=DEFAULT_MCP_SERVER)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=None,
                        help="Reqable API port override; omit to use Reqable's configured port.")
    parser.add_argument("--delay-min", type=float, default=3.0)
    parser.add_argument("--delay-max", type=float, default=4.5)
    parser.add_argument("--output", type=Path, default=None)
    parser.add_argument("--links-output", type=Path, default=None)
    parser.add_argument("--capture-records", type=Path, default=None,
                        help="Read a header-free JSON array exported from Reqable MCP instead of starting a local MCP process.")
    args = parser.parse_args()
    if args.delay_min < 3 or args.delay_max < args.delay_min:
        parser.error("delay bounds must be ordered and the minimum must be at least 3 seconds")
    if args.capture_records is None and not args.server.is_file():
        print(f"Reqable MCP server not found: {args.server}", file=sys.stderr)
        return 2

    repo_root = Path(__file__).resolve().parents[2]
    output = args.output or repo_root / ".local" / "artifacts" / "pdd-products-capture.json"
    links_output = args.links_output or repo_root / ".local" / "artifacts" / "pdd-product-links.csv"
    if args.capture_records is not None:
        records = json.loads(args.capture_records.read_text(encoding="utf-8"))
        if isinstance(records, dict):
            records = records.get("records", [])
        if not isinstance(records, list):
            parser.error("capture manifest must be a JSON array or an object with a records array")
        products, pages = collect_pages(None, [], args.delay_min, args.delay_max, records)
    else:
        client = McpClient(args.server, args.host, args.port)
        try:
            tools = client.start()
            try:
                status = unwrap_tool_result(client.call_tool(tool_name(tools, "capture_live_status"), {}))
            except RuntimeError:
                # A Reqable build may expose record queries while omitting the status endpoint.
                status = {"status": "unknown"}
            if isinstance(status, dict) and status.get("status") == "inactive":
                print("Reqable live capture is inactive; start capture and load the product list first.", file=sys.stderr)
                return 3
            try:
                products, pages = collect_pages(client, tools, args.delay_min, args.delay_max)
            except RuntimeError as error:
                print(
                    f"Reqable MCP record lookup failed: {error}. "
                    "Export a header-free capture manifest and pass --capture-records.",
                    file=sys.stderr,
                )
                return 5
        finally:
            client.close()

    declared_totals = [int(page["total"]) for page in pages if isinstance(page.get("total"), (int, float))]
    declared_total = max(declared_totals) if declared_totals else None
    complete = declared_total is not None and len(products) >= declared_total
    links = [
        {"product_id": product.get("id"), "goods_name": product.get("goods_name"), **link}
        for product in products
        for link in collect_links(product)
    ]
    payload = {
        "source": "Reqable live captures; no private request replay",
        "mall_id": products[0].get("mall_id") if products else None,
        "mall_name": products[0].get("mall_name") if products else None,
        "complete": complete,
        "declared_total": declared_total,
        "fetched_unique_products": len(products),
        "pages": pages,
        "links": links,
        "products": products,
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    links_output.parent.mkdir(parents=True, exist_ok=True)
    with links_output.open("w", encoding="utf-8-sig", newline="") as links_file:
        writer = csv.DictWriter(links_file, fieldnames=["product_id", "goods_name", "field", "url"])
        writer.writeheader()
        writer.writerows(links)
    print(
        json.dumps(
            {
                "complete": complete,
                "declared_total": declared_total,
                "fetched_unique_products": len(products),
                "captured_url_fields": len(links),
                "page_requests": pages,
                "output": str(output),
                "links_output": str(links_output),
            },
            ensure_ascii=False,
        )
    )
    return 0 if complete else 4


if __name__ == "__main__":
    raise SystemExit(main())

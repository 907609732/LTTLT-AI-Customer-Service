#!/usr/bin/env python3
"""Read-only Pinduoduo seller product collector using a dedicated local Chrome profile.

This script observes the seller page's own list/detail requests. It never calls the
private PDD endpoints directly, replays a captured request, or submits a product form.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import mimetypes
import os
import random
import re
import sys
import tempfile
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any, Iterable
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parents[2]
ARTIFACTS = ROOT / ".local" / "artifacts" / "pdd-import"
LIST_URL = "https://mms.pinduoduo.com/goods/goods_list"
DETAIL_ORIGIN = "https://mms.pinduoduo.com"
DETAIL_PATH = "/glide/v2/mms/query/commit/on_shop/detail"
LIST_PATH = "/vodka/v2/mms/query/display/mall/goodsList"
MAX_IMAGE_BYTES = 10 * 1024 * 1024
MAX_PRODUCT_BYTES = 50 * 1024 * 1024
PLACEHOLDER = "暂未进行AI训练"
# 此表达式由同版 TypeScript 区块读取器序列化；Python 运行时无需 Node。
METADATA_DOM = "function readPddProductMetadataDom(productId) {\n  const url2 = new URL(location.href);\n  if (url2.origin !== \"https://mms.pinduoduo.com\" || url2.pathname !== \"/goods/goods_detail\" || url2.searchParams.get(\"goods_id\") !== productId || url2.username || url2.password)\n    throw Error(\"\\u5546\\u54C1\\u6587\\u5B57\\u8D44\\u6599\\u9875\\u9762\\u6765\\u6E90\\u6216\\u7F16\\u53F7\\u4E0D\\u4E00\\u81F4\");\n  if (!(document.body.innerText || document.body.textContent || \"\").match(\n    new RegExp(`ID[:\\uFF1A]\\\\s*${productId}(?!\\\\d)`)\n  ))\n    throw Error(\"\\u5546\\u54C1\\u6587\\u5B57\\u8D44\\u6599\\u9875\\u9762\\u8EAB\\u4EFD\\u5C1A\\u672A\\u6838\\u5B9E\");\n  const text = (node2) => {\n    if (!node2) return \"\";\n    const copy = node2.cloneNode(true);\n    for (const ignored of Array.from(copy.querySelectorAll(\"style,script,button\"))) ignored.remove();\n    return (copy.textContent || \"\").replace(/\\u00a0/g, \" \").trim();\n  };\n  const rows = Array.from(document.querySelectorAll(\".goods-detail-item .item-list\"));\n  const row = (label) => {\n    const found = rows.filter(\n      (node2) => text(node2.querySelector(\":scope > .item-list-label\")) === label\n    );\n    return found.length === 1 ? found[0] : void 0;\n  };\n  const value = (label) => text(row(label)?.querySelector(\":scope > .item-list-text\"));\n  const coverage = {\n    basic: { status: \"unavailable\", source: \"page\", reason: \"\\u6807\\u9898\\u6216\\u5206\\u7C7B\\u533A\\u57DF\\u672A\\u53D6\\u5F97\" },\n    attributes: {\n      status: \"unavailable\",\n      source: \"page\",\n      reason: \"\\u5C5E\\u6027\\u533A\\u57DF\\u672A\\u5B8C\\u6210\\u52A0\\u8F7D\\uFF0C\\u4E0D\\u80FD\\u7528\\u4E3B\\u54CD\\u5E94null\\u786E\\u8BA4\\u65E0\\u5C5E\\u6027\"\n    },\n    description: { status: \"unavailable\", source: \"page\", reason: \"\\u63CF\\u8FF0\\u533A\\u57DF\\u672A\\u53D6\\u5F97\" },\n    services: { status: \"unavailable\", source: \"page\", reason: \"\\u670D\\u52A1\\u4E0E\\u627F\\u8BFA\\u533A\\u57DF\\u672A\\u5B8C\\u6574\\u53D6\\u5F97\" },\n    shipping: { status: \"unavailable\", source: \"page\", reason: \"\\u914D\\u9001\\u6A21\\u677F\\u53CA\\u533A\\u57DF\\u672A\\u5B8C\\u6574\\u53D6\\u5F97\" }\n  };\n  const title = value(\"\\u5546\\u54C1\\u6807\\u9898\");\n  const categoryPath = value(\"\\u5546\\u54C1\\u5206\\u7C7B\").split(/\\s*>\\s*/).filter(Boolean);\n  if (title && categoryPath.length)\n    coverage.basic = { status: \"captured\", source: \"page\", reason: \"\" };\n  const description = value(\"\\u5546\\u54C1\\u63CF\\u8FF0\");\n  if (row(\"\\u5546\\u54C1\\u63CF\\u8FF0\"))\n    coverage.description = {\n      status: description ? \"captured\" : \"empty\",\n      source: \"page\",\n      reason: description ? \"\" : \"\\u5DF2\\u52A0\\u8F7D\\u7684\\u63CF\\u8FF0\\u533A\\u57DF\\u4E3A\\u7A7A\"\n    };\n  const attributes = Array.from(row(\"\\u5546\\u54C1\\u5C5E\\u6027\")?.querySelectorAll(\".property-list\") ?? []).map(\n    (node2) => ({\n      name: text(node2.querySelector(\".item-label\")),\n      value: text(node2.querySelector(\".item-value\"))\n    })\n  );\n  if (attributes.length && attributes.every((item) => item.name && item.value))\n    coverage.attributes = { status: \"captured\", source: \"page\", reason: \"\" };\n  else if (/^(?:无|暂无属性|无商品属性)$/.test(value(\"\\u5546\\u54C1\\u5C5E\\u6027\")))\n    coverage.attributes = { status: \"empty\", source: \"page\", reason: \"\\u9875\\u9762\\u660E\\u786E\\u65E0\\u5C5E\\u6027\" };\n  const names = [\n    \"\\u5546\\u54C1\\u7C7B\\u578B\",\n    \"\\u662F\\u5426\\u4E8C\\u624B\",\n    \"\\u662F\\u5426\\u4FDD\\u5BC6\\u53D1\\u8D27\",\n    \"\\u662F\\u5426\\u5B9A\\u5236\",\n    \"\\u662F\\u5426\\u9884\\u552E\",\n    \"\\u627F\\u8BFA\\u53D1\\u8D27\\u65F6\\u95F4\",\n    \"\\u62FC\\u5355\\u8981\\u6C42\",\n    \"\\u627F\\u8BFA\"\n  ];\n  const serviceCommitments = names.flatMap(\n    (name) => value(name) ? [{ name, value: value(name) }] : []\n  );\n  const missing = names.filter((name) => !value(name));\n  if (!missing.length) coverage.services = { status: \"captured\", source: \"page\", reason: \"\" };\n  else coverage.services.reason = `\\u672A\\u53D6\\u5F97\\uFF1A${missing.join(\"\\u3001\")}`;\n  const template = row(\"\\u8FD0\\u8D39\\u6A21\\u677F\");\n  const regionBlock = (name) => {\n    const found = Array.from(template?.querySelectorAll(\".temp-list\") ?? []).filter(\n      (node2) => text(node2.querySelector(\".temp-list-label\")) === name\n    );\n    return found.length === 1 ? found[0].querySelector(\".temp-list-text\") : null;\n  };\n  const regions = (node2) => !node2 ? null : text(node2) === \"\\u65E0\" ? [] : text(node2).split(/[、，,\\r\\n]+/).map((s) => s.trim()).filter(Boolean);\n  const templateName = text(template?.querySelector(\".template-name\")) || null;\n  const freeRegions = regions(regionBlock(\"\\u5305\\u90AE\\u914D\\u9001\\u533A\\u57DF\"));\n  const excludedRegions = regions(regionBlock(\"\\u4E0D\\u914D\\u9001\\u533A\\u57DF\"));\n  const paidBlock = regionBlock(\"\\u4E70\\u5BB6\\u4ED8\\u8FD0\\u8D39\\u533A\\u57DF\");\n  const groups = Array.from(paidBlock?.querySelectorAll(\".region-wrap\") ?? []);\n  const rawPaidRules = !paidBlock ? null : text(paidBlock) === \"\\u65E0\" ? [] : groups.length ? groups.map((group) => ({\n    regions: text(group.firstElementChild).replace(/^\\d+[）)]\\s*/, \"\").split(/[、，,\\r\\n]+/).map((s) => s.trim()).filter(Boolean),\n    ruleText: text(group.querySelector(\".cost-text\"))\n  })) : null;\n  const paidRules = rawPaidRules?.every((rule) => rule.regions.length && rule.ruleText) ? rawPaidRules : null;\n  if (templateName && freeRegions !== null && excludedRegions !== null && paidRules !== null && paidRules.every((rule) => rule.regions.length && rule.ruleText))\n    coverage.shipping = { status: \"captured\", source: \"page\", reason: \"\" };\n  return {\n    productId,\n    title,\n    description,\n    categoryPath,\n    attributes: attributes.filter((item) => item.name && item.value),\n    serviceCommitments,\n    shipping: { templateName, freeRegions, paidRules, excludedRegions },\n    collectionCoverage: coverage\n  };\n}"
IMAGE_HOSTS = ("pddpic.com", "yangkeduo.com")
BITMAPS = (
    ("image/jpeg", (b"\xff\xd8\xff",), ".jpg"),
    ("image/png", (b"\x89PNG\r\n\x1a\n",), ".png"),
    ("image/gif", (b"GIF87a", b"GIF89a"), ".gif"),
    ("image/webp", (b"RIFF",), ".webp"),
)


class CollectionError(RuntimeError):
    """A verified identity, page, or authorization boundary failed."""


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def is_allowed_image_url(value: Any) -> bool:
    if not isinstance(value, str) or len(value) > 4000:
        return False
    try:
        parsed = urlparse(value)
        return (
            parsed.scheme == "https"
            and parsed.hostname is not None
            and parsed.username is None
            and parsed.password is None
            and parsed.port is None
            and any(parsed.hostname == host or parsed.hostname.endswith("." + host) for host in IMAGE_HOSTS)
        )
    except ValueError:
        return False


def image_magic(data: bytes, content_type: str) -> tuple[str, str]:
    if not data or len(data) > MAX_IMAGE_BYTES:
        raise ValueError("图片为空或超过10MB")
    mime = content_type.split(";", 1)[0].strip().lower()
    for expected, signatures, suffix in BITMAPS:
        if mime == expected and any(data.startswith(sig) for sig in signatures):
            if expected == "image/webp" and data[8:12] != b"WEBP":
                continue
            return expected, suffix
    raise ValueError("图片响应的MIME类型与真实位图字节不匹配")


def live_detail_payload(body: Any, expected_product_id: str, expected_mall_id: str) -> dict[str, Any]:
    if not isinstance(body, dict) or body.get("success") is not True:
        raise CollectionError("平台商品详情响应未成功")
    result = body.get("result")
    if not isinstance(result, dict):
        raise CollectionError("平台商品详情响应缺少 result")
    product_id = str(result.get("goods_id", ""))
    mall_id = str(result.get("mall_id", ""))
    if product_id != expected_product_id:
        raise CollectionError("详情响应商品编号与当前列表/链接不一致")
    if mall_id != expected_mall_id:
        raise CollectionError(f"店铺ID不一致：期望 {expected_mall_id}，响应为 {mall_id or '空'}")
    return result


def _entries(value: Any) -> list[tuple[int, dict[str, Any]]]:
    if not isinstance(value, list):
        return []
    result: list[tuple[int, dict[str, Any]]] = []
    for position, item in enumerate(value, 1):
        if not isinstance(item, dict) or item.get("is_deleted") in (True, 1, "1"):
            continue
        result.append((position, item))
    return result


def _specification(sku: dict[str, Any]) -> list[dict[str, str]]:
    raw = sku.get("spec")
    if not isinstance(raw, list):
        return []
    return [
        {"name": str(row.get("parent_name", "")).strip(), "value": str(row.get("spec_name", "")).strip()}
        for row in raw
        if isinstance(row, dict) and row.get("parent_name") and row.get("spec_name")
    ]


def _price_yuan(sku: dict[str, Any], yuan_key: str, fen_key: str) -> str | None:
    raw = sku.get(yuan_key)
    if raw not in (None, ""):
        try:
            amount = Decimal(str(raw))
        except InvalidOperation as exc:
            raise CollectionError("商品价格字段无法解析") from exc
        if amount < 0 or amount.as_tuple().exponent < -2:
            raise CollectionError("商品价格精度或范围未核对")
        return f"{amount:.2f}"
    raw = sku.get(fen_key)
    if raw in (None, ""):
        return None
    if not re.fullmatch(r"\d+", str(raw)):
        raise CollectionError("商品分值价格格式未核对")
    return f"{Decimal(str(raw)) / 100:.2f}"


def _without_dynamic_inventory(value: Any) -> Any:
    """服务承诺可能嵌套平台动态字段；库存相关键不能进入静态商品文件。"""
    if isinstance(value, dict):
        output = {}
        for key, item in value.items():
            normalized = re.sub(r"[^a-z0-9]", "", str(key).casefold())
            if any(token in normalized for token in ("stock", "quantity", "inventory", "isonsale")):
                continue
            output[str(key)] = _without_dynamic_inventory(item)
        return output
    if isinstance(value, list):
        return [_without_dynamic_inventory(item) for item in value]
    return value


def _image_records(value: Any, group: str) -> tuple[list[dict[str, Any]], list[tuple[dict[str, Any], str]]]:
    records: list[dict[str, Any]] = []
    pending: list[tuple[dict[str, Any], str]] = []
    for position, row in _entries(value):
        url = row.get("url")
        item: dict[str, Any] = {
            "position": position,
            "image_path": None,
            "description": PLACEHOLDER,
            "download_status": "pending",
            "_filename_stem": f"{'carousel' if group == 'carousel_images' else 'detail'}_{position:02d}",
        }
        if isinstance(url, str) and is_allowed_image_url(url):
            pending.append((item, url))
        else:
            item["download_status"] = "failed"
            item["error"] = "详情响应未提供受支持的 HTTPS 图片地址"
        records.append(item)
    return records, pending


def empty_metadata(product_id: str, reason: str) -> dict[str, Any]:
    """未知区块必须显式记录，不能把空数组当作已确认无资料。"""
    return {"productId": product_id, "categoryPath": [], "serviceCommitments": [], "shipping": {"templateName": None, "freeRegions": None, "paidRules": None, "excludedRegions": None}, "collectionCoverage": {name: {"status": "unavailable", "source": "page", "reason": reason[:1000]} for name in ("basic", "attributes", "description", "services", "shipping")}}


def merge_metadata(result: dict[str, Any], page: dict[str, Any], evidence: dict[str, Any]) -> dict[str, Any]:
    """仅比较已核对响应和固定页面区块，不把补充请求原文导出。"""
    if page.get("productId") != str(result.get("goods_id")):
        raise CollectionError("商品文字资料编号与原生响应不一致")
    merged = json.loads(json.dumps(page))
    coverage = merged["collectionCoverage"]
    def fail(section: str, reason: str) -> None:
        coverage[section] = {"status": "unavailable", "source": "native+page", "reason": reason}
    cats = [x.strip() for x in result.get("cats", []) if isinstance(x, str) and x.strip()] if isinstance(result.get("cats"), list) else None
    if page.get("title") != result.get("goods_name") or cats is not None and cats != page.get("categoryPath"):
        fail("basic", "页面标题或分类与本轮原生响应冲突")
    if page.get("description") != (result.get("goods_desc") or ""):
        fail("description", "页面描述与本轮原生响应冲突")
    actual = evidence.get("attributes")
    if actual is not None and sorted(actual, key=lambda x: x["name"]) != sorted(page.get("attributes", []), key=lambda x: x["name"]):
        fail("attributes", "页面属性与本轮原生属性响应冲突")
    elif evidence.get("propertiesReady") and actual == [] and not page.get("attributes"):
        coverage["attributes"] = {"status": "empty", "source": "native+page", "reason": "本商品属性请求成功并明确返回空列表，页面无属性条目"}
    if not evidence.get("propertiesReady"):
        fail("attributes", evidence.get("propertiesError") or "尚未确认本商品属性请求完成，不能采用属性条目或空态")
    shipping = page.get("shipping", {})
    if not evidence.get("shippingReady"):
        fail("shipping", evidence.get("shippingError") or "本商品运费模板补充请求尚未完成或身份不符")
    elif evidence.get("templateName") != shipping.get("templateName"):
        fail("shipping", "页面运费模板名称与本轮原生响应冲突")
    elif evidence.get("paidGroups") != len(shipping.get("paidRules") or []):
        fail("shipping", "页面收费区域组数与本轮模板不一致")
    elif evidence.get("freeRegionCount") is not None and len(shipping.get("freeRegions") or []) != evidence["freeRegionCount"] or evidence.get("excludedRegionCount") is not None and len(shipping.get("excludedRegions") or []) != evidence["excludedRegionCount"]:
        fail("shipping", "页面配送地区数量与本轮原生模板不一致")
    elif evidence.get("paidAmounts"):
        for index, row in enumerate(shipping.get("paidRules") or []):
            match = re.fullmatch(r"付费规则：([\d.]+)[^\d\s]+内([\d.]+)元，每增加([\d.]+)[^\d\s]+，加([\d.]+)元", row["ruleText"])
            amount = evidence["paidAmounts"][index]
            if match and (Decimal(match[1]) != Decimal(str(amount["firstStandard"])) or Decimal(match[2])*100 != amount["firstCost"] or Decimal(match[3]) != Decimal(str(amount["addStandard"])) or Decimal(match[4])*100 != amount["addCost"]):
                fail("shipping", "页面收费金额或计费步长与本轮原生模板冲突")
    return merged


def project_product(result: dict[str, Any], product_id: str, mall_id: str, source_url: str, metadata: dict[str, Any] | None = None) -> tuple[dict[str, Any], list[tuple[dict[str, Any], str]]]:
    """Project only stable product facts and prices; stock and raw platform payload are excluded."""
    groups: dict[str, list[dict[str, Any]]] = {}
    pending: list[tuple[dict[str, Any], str]] = []
    for key, group in (("carousel_gallery", "carousel_images"), ("detail_gallery", "detail_images")):
        records, downloads = _image_records(result.get(key), group)
        groups[group] = records
        pending.extend(downloads)

    sku_rows = result.get("skus") if isinstance(result.get("skus"), list) else []
    skus: list[dict[str, Any]] = []
    sku_images: list[dict[str, Any]] = []
    seen_skus: set[str] = set()
    for position, row in enumerate(sku_rows, 1):
        if not isinstance(row, dict):
            continue
        sku_id = str(row.get("sku_id", "")).strip()
        if not sku_id or sku_id in seen_skus:
            raise CollectionError("SKU编号缺失或重复，未导出不确定规格")
        seen_skus.add(sku_id)
        specs = _specification(row)
        thumb = row.get("thumb_url")
        sku_picture = {
            "sku_id": sku_id,
            "position": position,
            "image_path": None,
            "description": PLACEHOLDER,
            "download_status": "pending",
            "_filename_stem": f"sku_{sku_id}",
        }
        if isinstance(thumb, str) and is_allowed_image_url(thumb):
            pending.append((sku_picture, thumb))
        else:
            sku_picture["download_status"] = "failed"
            sku_picture["error"] = "SKU未提供受支持的 HTTPS 图片地址"
        sku_images.append(sku_picture)
        prices = {
            "captured_at": now_iso(),
            "group_yuan": _price_yuan(row, "multi_price_in_yuan", "multi_price"),
            "single_yuan": _price_yuan(row, "price_in_yuan", "price"),
        }
        skus.append(
            {
                "sku_id": sku_id,
                "specification": specs,
                "merchant_code": str(row.get("out_sku_sn") or ""),
                "prices": prices,
            }
        )

    # These are the only optional native fields projected as product attributes. Unknown raw
    # keys are deliberately not copied; in particular quantity/is_onsale never enter exports.
    attributes: list[dict[str, str]] = []
    raw_attributes = result.get("goods_property_list") or result.get("goods_properties")
    if isinstance(raw_attributes, list):
        for row in raw_attributes:
            if isinstance(row, dict):
                name = str(row.get("name") or row.get("parent_name") or "").strip()
                value = str(row.get("value") or row.get("spec_name") or "").strip()
                if name and value:
                    attributes.append({"name": name[:200], "value": value[:1000]})

    metadata = metadata or result.get("_text_metadata") or empty_metadata(product_id, "尚未完成页面文字区块核对")
    coverage = metadata["collectionCoverage"]
    if "attributes" in metadata:
        attributes = metadata["attributes"]
    product_info = {
        "product_id": product_id,
        "title": str(result.get("goods_name") or "").strip(),
        "merchant_code": str(result.get("out_goods_sn") or ""),
        "description": str(result.get("goods_desc") or ""),
        "attributes": attributes,
        "carousel_images": groups["carousel_images"],
        "detail_images": groups["detail_images"],
        "skus": skus,
        "sku_images": sku_images,
        "category_path": metadata["categoryPath"],
        "service_commitments": metadata["serviceCommitments"],
        "shipping": {"template_name": metadata["shipping"]["templateName"], "free_regions": metadata["shipping"]["freeRegions"], "paid_rules": [{"regions": row["regions"], "rule_text": row["ruleText"]} for row in metadata["shipping"]["paidRules"]] if metadata["shipping"]["paidRules"] is not None else None, "excluded_regions": metadata["shipping"]["excludedRegions"]},
        "collection_coverage": coverage,
        "source_url": source_url,
    }
    if not product_info["title"]:
        raise CollectionError("详情响应缺少商品标题")
    return (
        {
            "schema_version": 1,
            "platform_store_id": mall_id,
            "captured_at": now_iso(),
            "product_info": product_info,
        },
        pending,
    )


def _atomic_write(path: Path, payload: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(payload)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temp_name, path)
    finally:
        if os.path.exists(temp_name):
            os.unlink(temp_name)


async def _download_images(context: Any, directory: Path, pending: Iterable[tuple[dict[str, Any], str]]) -> dict[str, int]:
    saved_bytes = 0
    saved = failed = 0
    for record, url in pending:
        try:
            if not is_allowed_image_url(url):
                raise ValueError("图片地址超出平台CDN范围")
            response = await context.request.get(url, timeout=20000, max_redirects=0)
            if response.status != 200:
                raise ValueError(f"图片HTTP状态为 {response.status}")
            body = await response.body()
            if saved_bytes + len(body) > MAX_PRODUCT_BYTES:
                raise ValueError("本商品图片累计超过50MB")
            content_type = response.headers.get("content-type", "")
            mime, suffix = image_magic(body, content_type)
            digest = hashlib.sha256(body).hexdigest()
            filename = f"{record.pop('_filename_stem', 'image')}{suffix}"
            target = directory / "images" / filename
            # A repeated collection may return different bytes for the same numbered slot.
            # Replace atomically so product.json can never point at stale bytes from a prior run.
            _atomic_write(target, body)
            # 同图仍分别落盘，因此每个输出位置都计入单品体积上限。
            saved_bytes += len(body)
            record["image_path"] = f"images/{filename}"
            record["download_status"] = "saved"
            record["mime_type"] = mime
            record["sha256"] = digest
            saved += 1
        except Exception as exc:  # One failed image is visible and does not discard other positions.
            record["download_status"] = "failed"
            record["error"] = str(exc)[:200]
            failed += 1
        finally:
            record.pop("_filename_stem", None)
    return {"saved": saved, "failed": failed, "bytes": saved_bytes}


def product_link(url: str) -> tuple[str, str]:
    parsed = urlparse(url)
    query = parse_qs(parsed.query)
    ids = query.get("goods_id") or []
    product_id = ids[0] if len(ids) == 1 else ""
    if parsed.scheme != "https" or parsed.netloc != "mms.pinduoduo.com" or parsed.path != "/goods/goods_detail" or parsed.fragment or not re.fullmatch(r"\d{6,25}", product_id):
        raise CollectionError("单品链接必须是拼多多后台 goods_detail 原链接并包含 goods_id")
    return product_id, url


def _deep_values(node: Any, keys: set[str]) -> list[Any]:
    found: list[Any] = []
    if isinstance(node, dict):
        for key, value in node.items():
            if key in keys:
                found.append(value)
            if isinstance(value, (dict, list)):
                found.extend(_deep_values(value, keys))
    elif isinstance(node, list):
        for value in node:
            found.extend(_deep_values(value, keys))
    return found


def _list_payload(body: Any) -> tuple[list[dict[str, Any]], int | None]:
    if isinstance(body, dict) and (
        body.get("error_code") == 54001
        or isinstance(body.get("result"), dict) and "verifyAuthToken" in body["result"]
    ):
        raise CollectionError("拼多多后台要求重新验证登录或通过安全校验（54001 verifyAuthToken）；采集未绕过此验证")
    if not isinstance(body, dict) or body.get("success") is not True:
        # 失败报告只留响应结构与错误码，不把整页商品或后台正文写进日志。
        result = body.get("result") if isinstance(body, dict) else None
        summary = {
            "top_level_keys": sorted(str(key) for key in body)[:24] if isinstance(body, dict) else [],
            "success": body.get("success", "<missing>") if isinstance(body, dict) else "<non-object>",
            "error_code": body.get("error_code", "<missing>") if isinstance(body, dict) else "<missing>",
            "result_type": type(result).__name__,
            "result_keys": sorted(str(key) for key in result)[:24] if isinstance(result, dict) else [],
        }
        raise CollectionError(f"平台商品列表请求未成功，已脱敏响应结构：{json.dumps(summary, ensure_ascii=False, sort_keys=True)}")
    arrays = _deep_values(body, {"goods_list", "goodsList", "items", "list"})
    rows = next((value for value in arrays if isinstance(value, list) and all(isinstance(x, dict) for x in value)), None)
    if rows is None:
        raise CollectionError("未识别平台商品列表响应结构")
    totals = [int(value) for value in _deep_values(body, {"total", "total_count", "totalCount"}) if str(value).isdigit()]
    if len(set(totals)) > 1:
        raise CollectionError("列表响应中出现互相冲突的平台总数")
    total = totals[0] if totals else None
    return rows, total


def _list_request_meta(request: Any) -> tuple[int | None, int | None]:
    """Read pagination values from the browser's own JSON request; never construct one."""
    try:
        payload = request.post_data_json
    except Exception:
        payload = None
    page_values = _deep_values(payload, {"page", "page_num", "pageNum", "current_page", "currentPage"})
    size_values = _deep_values(payload, {"page_size", "pageSize", "size", "limit"})
    def unique_int(values: list[Any], field: str) -> int | None:
        parsed = {int(value) for value in values if str(value).isdigit()}
        if len(parsed) > 1:
            raise CollectionError(f"原生列表请求的{field}字段互相冲突")
        return next(iter(parsed)) if parsed else None

    return unique_int(page_values, "页码"), unique_int(size_values, "分页大小")


def _list_row_ids(rows: list[dict[str, Any]]) -> list[str]:
    output: list[str] = []
    for row in rows:
        values = _deep_values(row, {"goods_id", "goodsId", "product_id", "productId"})
        product_id = next((str(value) for value in values if re.fullmatch(r"\d{6,25}", str(value))), "")
        if not product_id:
            raise CollectionError("商品列表响应缺少可核对的平台商品ID")
        output.append(product_id)
    if len(output) != len(set(output)):
        raise CollectionError("商品列表响应内存在重复商品ID")
    return output


LIST_DOM = r"""() => {
  const root=document.querySelector('#pdd-app-skeleton-main-content');
  if(!root) return {error:'商品列表容器未加载'};
  const txt=n=>(n?.innerText||n?.textContent||'').trim();
  const tables=[...root.querySelectorAll('table,[role=table]')].filter(t=>[...t.querySelectorAll('th,[role=columnheader]')].some(h=>/商品信息|商品名称/.test(txt(h))));
  if(tables.length!==1) return {error:'商品列表表格无法唯一识别'};
  const table=tables[0], headers=[...table.querySelectorAll('th,[role=columnheader]')].map(txt);
  const index=headers.findIndex(x=>/商品信息|商品名称/.test(x));
  const rows=[...table.querySelectorAll('tbody tr,[role=rowgroup] [role=row]')].filter(r=>r.querySelector('td,[role=cell]'));
  const items=[];
  for(const row of rows){
    const cells=[...row.querySelectorAll('td,[role=cell]')], cell=cells[index];
    if(!cell||cells.length!==headers.length) return {error:'商品行字段数量不一致'};
    const text=txt(cell), id=(text.match(/(?:商品\s*ID|ID)\s*[：:]\s*(\d{6,25})/i)||[])[1];
    const link=[...cell.querySelectorAll('a[href]')].find(a=>txt(a)&&!/^(编辑|复制|推广|详情|查看|更多)$/.test(txt(a)));
    let href=link?.href||'';
    if(href){const u=new URL(href,location.href); if(u.origin!=='https://mms.pinduoduo.com') return {error:'商品标题链接跨域'};}
    const linkId=href?new URL(href).searchParams.get('goods_id'):null;
    if(!id||!linkId||id!==linkId) return {error:'商品ID与原生标题链接不一致'};
    items.push({id,title:txt(link),href});
  }
  const totalMatch=txt(root).match(/共(?:有|计)?\s*(\d+)\s*(?:条|件|个商品)/);
  const active=root.querySelector('[aria-current=page]');
  const activeText=txt(active);
  const sizeText=[...root.querySelectorAll('button,[role=combobox],.ant-select-selection-item')].map(txt).find(x=>/\d+\s*条\s*\/\s*页|每页\s*\d+/.test(x))||'';
  const next=root.querySelector('a[rel=next],button[aria-label=下一页],[role=button][aria-label=下一页],li[title=下一页]');
  const disabled=n=>!n||n.getAttribute('aria-disabled')==='true'||n.disabled||/disabled/.test(n.className||'');
  const all=[...root.querySelectorAll('[role=tab],[class*=TAB_tabItem_]')].find(n=>/^全部(?:商品)?(?:\s*[（(]?\d+[）)]?)?$/.test(txt(n)));
  return {items,total:totalMatch?Number(totalMatch[1]):null,page:/^\d+$/.test(activeText)?Number(activeText):null,pageSize:sizeText,allSelected:!!all&&(/active|selected/.test(all.className||'')||all.getAttribute('aria-selected')==='true'),hasNext:!disabled(next)};
}"""


def _detail_url_ok(value: str, product_id: str) -> bool:
    try:
        current_id, _ = product_link(value)
        return current_id == product_id
    except CollectionError:
        return False


async def _check_seller_page(page: Any) -> None:
    parsed = urlparse(page.url)
    if parsed.scheme != "https" or parsed.netloc != "mms.pinduoduo.com":
        raise CollectionError("拼多多后台页面来源已变化，停止采集")
    if re.search(r"/(?:login|signin|passport)(?:/|$)", parsed.path, re.I):
        raise CollectionError("拼多多登录已失效，请在专用Chrome配置中登录后重新运行")
    body = (await page.locator("body").inner_text(timeout=3000)).replace(" ", "")
    if re.search(r"验证码|安全验证|访问过于频繁|操作频繁|请求过于频繁", body):
        raise CollectionError("拼多多触发验证码或访问频率限制，批次已暂停")


async def _pause() -> None:
    await asyncio.sleep(random.uniform(3.0, 4.5))


async def _extract_response(response: Any, allowed_paths: set[str] | None = None) -> Any:
    parsed = urlparse(response.url)
    if (
        response.status != 200
        or parsed.scheme != "https"
        or parsed.netloc != "mms.pinduoduo.com"
        or parsed.path not in (allowed_paths or {DETAIL_PATH})
    ):
        return None
    body = await response.body()
    if len(body) > 2 * 1024 * 1024:
        raise CollectionError("商品原生响应超出2MB观察边界，未截断采用")
    return json.loads(body.decode("utf-8"))


async def _wait_detail_response(page: Any, product_id: str, mall_id: str, target_url: str) -> dict[str, Any]:
    if not _detail_url_ok(target_url, product_id):
        raise CollectionError("详情链接商品编号与列表行不一致")
    evidence: dict[str, Any] = {}
    template: dict[str, Any] = {}
    tasks: set[asyncio.Task[Any]] = set()
    paths = {"/draco-ms/mms/query-goods-property", "/express_inf/cost_template/get_one", "/express_inf/cost_template/queryAllRegion"}
    async def supplemental(response: Any) -> None:
        try:
            parsed = urlparse(response.url)
            if parsed.scheme != "https" or parsed.netloc != "mms.pinduoduo.com" or parsed.path not in paths or response.request.frame != page.main_frame:
                return
            if parsed.path.endswith("query-goods-property"):
                payload = json.loads(response.request.post_data) if response.request.post_data else {k: v[0] for k, v in parse_qs(parsed.query).items()}
                if str(payload.get("goods_id", "")) != product_id:
                    return
            body = await _extract_response(response, paths)
            if not isinstance(body, dict) or body.get("success") is not True:
                evidence["propertiesError" if parsed.path.endswith("query-goods-property") else "shippingError"] = "平台补充查询未成功，HTTP " + str(response.status)
                return
            value = body.get("result")
            if parsed.path.endswith("query-goods-property") and isinstance(value, dict) and isinstance(value.get("goods_properties"), list):
                rows = []
                for item in value["goods_properties"]:
                    if not isinstance(item, dict) or not isinstance(item.get("name"), str) or not isinstance(item.get("values"), list):
                        return
                    values = item["values"]
                    if any(not isinstance(v, dict) or not isinstance(v.get("value"), str) or not v["value"].strip() for v in values):
                        return
                    if values:
                        rows.append({"name": item["name"].strip(), "value": "、".join(v["value"].strip() + str(v.get("unit") or "").strip() for v in values)})
                evidence.update(attributes=rows, propertiesReady=True)
            elif parsed.path.endswith("get_one") and isinstance(value, dict) and isinstance(value.get("dispatchCost"), list):
                template.update(id=str(value.get("costTemplateId", "")), name=value.get("costTemplateName"), paidGroups=len(value["dispatchCost"]))
                amounts = value["dispatchCost"]
                if all(isinstance(row, dict) and all(isinstance(row.get(key), (int, float)) and not isinstance(row[key], bool) and row[key] >= 0 for key in ("firstStandard", "firstCost", "addStandard", "addCost")) for row in amounts):
                    template["paidAmounts"] = [{key: row[key] for key in ("firstStandard", "firstCost", "addStandard", "addCost")} for row in amounts]
                areas = value.get("dispatchFree", {}).get("areaList") if isinstance(value.get("dispatchFree"), dict) else None
                if isinstance(areas, list) and all(isinstance(area, dict) and set(area) == {"province"} for area in areas):
                    template["freeRegionCount"] = len(areas)
                if isinstance(value.get("nondeliveryAreas"), list) and all(isinstance(area, int) for area in value["nondeliveryAreas"]):
                    template["excludedRegionCount"] = len(value["nondeliveryAreas"])
            elif parsed.path.endswith("queryAllRegion") and isinstance(value, list) and value:
                evidence["regionsReady"] = True
        except Exception:
            evidence["propertiesError" if urlparse(response.url).path.endswith("query-goods-property") else "shippingError"] = "平台补充查询连接失败或字段未识别，当前区域未取得"
            # 可保留主详情和图片，但补充响应失败不能被声明为完整资料。
            return
    def observe(response: Any) -> None:
        if urlparse(response.url).path not in paths or len(tasks) >= 100:
            return
        task = asyncio.create_task(supplemental(response))
        tasks.add(task)
        task.add_done_callback(tasks.discard)
    page.on("response", observe)
    try:
        async with page.expect_response(
            lambda r: urlparse(r.url).scheme == "https"
            and urlparse(r.url).netloc == "mms.pinduoduo.com"
            and urlparse(r.url).path == DETAIL_PATH,
            timeout=30000,
        ) as info:
            await page.goto(target_url, wait_until="domcontentloaded", timeout=45000)
        body = await _extract_response(await info.value)
        await _check_seller_page(page)
        result = live_detail_payload(body, product_id, mall_id)
        if not evidence.get("propertiesReady") and isinstance(result.get("goods_property_list"), list):
            rows = result["goods_property_list"]
            if all(isinstance(row, dict) and isinstance(row.get("name"), str) and isinstance(row.get("value"), str) for row in rows):
                evidence.update(propertiesReady=True, attributes=[{"name": row["name"].strip(), "value": row["value"].strip()} for row in rows])
        metadata = None
        previous = ""
        stable = False
        until = asyncio.get_running_loop().time() + 15
        while asyncio.get_running_loop().time() < until:
            await _check_seller_page(page)
            try:
                snapshot = await page.evaluate("(" + METADATA_DOM + ")", product_id)
                evidence["shippingReady"] = bool(evidence.get("regionsReady") and template.get("id") == str(result.get("cost_template_id")) and template.get("name"))
                evidence.update(templateName=template.get("name"), paidGroups=template.get("paidGroups"))
                for key in ("paidAmounts", "freeRegionCount", "excludedRegionCount"):
                    if key in template:
                        evidence[key] = template[key]
                metadata = merge_metadata(result, snapshot, evidence)
                signature = json.dumps(metadata, sort_keys=True, ensure_ascii=False)
                stable = signature == previous
                previous = signature
                if stable and all(row["status"] != "unavailable" for row in metadata["collectionCoverage"].values()):
                    break
            except Exception:
                stable = False
            await asyncio.sleep(0.2)
        if metadata is None:
            metadata = empty_metadata(product_id, "未取得可核对的页面文字区域")
        elif not stable:
            for row in metadata["collectionCoverage"].values():
                row.update(status="unavailable", reason="页面资料在本次等待内未稳定，不能采用过渡内容")
        result["_text_metadata"] = metadata
        return result
    except Exception as exc:
        if isinstance(exc, CollectionError):
            raise
        raise CollectionError(f"未观察到当前详情页的商品原生响应：{exc}") from exc
    finally:
        page.remove_listener("response", observe)
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)


async def _read_list_response(page: Any, *, trigger: Any | None = None, navigate: bool = False) -> dict[str, Any]:
    try:
        async with page.expect_response(
            lambda r: urlparse(r.url).scheme == "https"
            and urlparse(r.url).netloc == "mms.pinduoduo.com"
            and urlparse(r.url).path == LIST_PATH,
            timeout=30000,
        ) as info:
            if navigate:
                await page.goto(LIST_URL, wait_until="domcontentloaded", timeout=45000)
            elif trigger:
                await trigger()
            response = await info.value
        body = await response.json()
    except Exception as exc:
        raise CollectionError(f"未观察到本次列表页面自身的 goodsList 响应：{exc}") from exc
    rows, total = _list_payload(body)
    current_page, page_size = _list_request_meta(response.request)
    return {"ids": _list_row_ids(rows), "total": total, "page": current_page, "page_size": page_size}


async def _read_initial_list_response(page: Any) -> dict[str, Any]:
    try:
        return await _read_list_response(page, navigate=True)
    except CollectionError as exc:
        if "54001 verifyAuthToken" not in str(exc):
            raise
        print("拼多多要求在官方页面完成登录或安全验证；请在专用 Chrome 窗口完成后回到终端按 Enter。", flush=True)
        await asyncio.to_thread(input, "官方验证完成后按 Enter 刷新商品列表：")
        await _pause()
        # 只重载后台页面，让平台自行发出新列表请求；不复用或构造认证参数。
        return await _read_list_response(page, navigate=True)


async def _select_all_and_hundred(page: Any) -> dict[str, Any]:
    observed = await _read_initial_list_response(page)
    await _check_seller_page(page)
    await page.locator("#pdd-app-skeleton-main-content").wait_for(timeout=30000)
    root = page.locator("#pdd-app-skeleton-main-content")
    all_tab = root.get_by_text(re.compile(r"^全部(?:商品)?(?:\s*[（(]?\d+[）)]?)?$"), exact=False).first
    all_class = (await all_tab.get_attribute("class") or "") if await all_tab.count() else ""
    all_selected = "active" in all_class or "selected" in all_class
    if await all_tab.count() and not all_selected and await all_tab.get_attribute("aria-selected") != "true":
        await _pause()
        observed = await _read_list_response(page, trigger=all_tab.click)
    await _pause()
    # Prefer native select controls, then the rendered pagination dropdown. No URL/API edits.
    selects = page.locator("#pdd-app-skeleton-main-content select")
    for index in range(await selects.count()):
        select = selects.nth(index)
        options = await select.locator("option").all_text_contents()
        if any("100" in option for option in options):
            target = await select.locator("option").evaluate_all("nodes => nodes.find(n => /100/.test(n.textContent||''))?.value")
            if target is not None:
                observed = await _read_list_response(page, trigger=lambda: select.select_option(target))
                break
    else:
        page_size = root.get_by_text(re.compile(r"(?:10|20|50|100)\s*条\s*/\s*页|每页\s*(?:10|20|50|100)"), exact=False).last
        if await page_size.count():
            await page_size.click()
            choice = page.get_by_text(re.compile(r"^(?:100\s*条\s*/\s*页|每页\s*100)$"), exact=False).last
            if await choice.count():
                observed = await _read_list_response(page, trigger=choice.click)
            else:
                raise CollectionError("分页菜单未提供100条/页选项；未修改请求参数")
        else:
            # Current page can already be configured to 100; a fresh page response proves it.
            if observed.get("page_size") != 100:
                raise CollectionError("当前列表实际请求不是每页100条，未通过页面控件核对")
    if observed.get("page") != 1 or observed.get("page_size") != 100:
        raise CollectionError("后台列表实际请求的页码或每页数量不是 1 / 100")
    return observed


async def _list_dom(page: Any) -> dict[str, Any]:
    value = await page.evaluate(LIST_DOM)
    if not isinstance(value, dict) or value.get("error"):
        raise CollectionError(str(value.get("error") if isinstance(value, dict) else "列表DOM读取失败"))
    return value


async def _verified_page_links(
    page: Any,
    response: dict[str, Any],
    expected_page: int,
    seen_products: set[str],
    stable_total: int | None,
) -> tuple[list[tuple[str, str]], dict[str, Any], bool, int | None]:
    await _check_seller_page(page)
    dom = await _list_dom(page)
    if dom.get("page") != expected_page:
        raise CollectionError("列表页码重复或未按顺序前进")
    if not dom.get("allSelected"):
        raise CollectionError("当前不是已核对的全部商品筛选范围")
    if not dom.get("pageSize") or not re.search(r"100", dom["pageSize"]):
        raise CollectionError("页面分页控件没有显示100条/页")
    if response.get("page") != expected_page or response.get("page_size") != 100:
        raise CollectionError("列表原生响应页码或每页数量没有核对为当前页/100")
    if response.get("total") is not None and stable_total is not None and response["total"] != stable_total:
        raise CollectionError("采集过程中平台商品总数发生变化，停止并报告部分采集")
    if dom.get("total") is not None and stable_total is not None and dom["total"] != stable_total:
        raise CollectionError("采集过程中页面商品总数发生变化，停止并报告部分采集")
    total = stable_total if stable_total is not None else dom.get("total") or response.get("total")
    if not isinstance(total, int) or total < 0:
        raise CollectionError("平台列表页没有可核对的商品总数")
    links: list[tuple[str, str]] = []
    page_ids: list[str] = []
    for item in dom["items"]:
        if item["id"] in seen_products:
            raise CollectionError("列表分页出现重复商品，停止并报告部分采集")
        if not _detail_url_ok(item["href"], item["id"]):
            raise CollectionError("列表标题原生链接不是匹配的商品详情页")
        seen_products.add(item["id"])
        page_ids.append(item["id"])
        links.append((item["id"], item["href"]))
    if page_ids != response["ids"]:
        raise CollectionError(f"第{expected_page}页DOM商品顺序与本次原生列表响应不一致")
    page_report = {"page": expected_page, "ids": page_ids, "total": total, "page_size": 100}
    return links, page_report, bool(dom.get("hasNext")), total


async def _save_product(context: Any, mall_id: str, product_id: str, target_url: str, result: dict[str, Any]) -> dict[str, Any]:
    package, pending = project_product(result, product_id, mall_id, target_url)
    directory = ARTIFACTS / mall_id / product_id
    download = await _download_images(context, directory, pending)
    product_json = directory / "product.json"
    _atomic_write(product_json, (json.dumps(package, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))
    groups = package["product_info"]
    counts = {
        "carousel_images": {"declared": len(groups["carousel_images"]), "saved": sum(x["download_status"] == "saved" for x in groups["carousel_images"]), "failed_positions": [{"position": x["position"], "error": x.get("error", "")} for x in groups["carousel_images"] if x["download_status"] == "failed"]},
        "detail_images": {"declared": len(groups["detail_images"]), "saved": sum(x["download_status"] == "saved" for x in groups["detail_images"]), "failed_positions": [{"position": x["position"], "error": x.get("error", "")} for x in groups["detail_images"] if x["download_status"] == "failed"]},
        "sku_images": {"declared": len(groups["sku_images"]), "saved": sum(x["download_status"] == "saved" for x in groups["sku_images"]), "failed_positions": [{"sku_id": x["sku_id"], "position": x["position"], "error": x.get("error", "")} for x in groups["sku_images"] if x["download_status"] == "failed"]},
    }
    sections = groups["collection_coverage"]
    return {"product_id": product_id, "title": groups["title"], "file": str(product_json.relative_to(ROOT)), "status": "complete" if download["failed"] == 0 and all(row["status"] != "unavailable" for row in sections.values()) else "partial", "groups": counts, "download": download, "sections": sections}


def _save_report(report: dict[str, Any]) -> None:
    _atomic_write(ARTIFACTS / "run-report.json", (json.dumps(report, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))


async def run_collection(args: argparse.Namespace) -> int:
    try:
        from playwright.async_api import async_playwright
    except ImportError:
        print("缺少 Playwright。请在项目虚拟环境执行：py -m pip install playwright；本机 Chrome 需已安装。", file=sys.stderr)
        return 2

    ARTIFACTS.mkdir(parents=True, exist_ok=True)
    profile = ARTIFACTS / "chrome-profile"
    report: dict[str, Any] = {"schema_version": 1, "platform_store_id": args.mall_id, "started_at": now_iso(), "mode": "all" if args.all else "single", "platform_total": None, "unique_products_read": 0, "products": [], "pages": [], "completion": "running", "failure_reasons": []}
    try:
        async with async_playwright() as playwright:
            context = await playwright.chromium.launch_persistent_context(str(profile), channel="chrome", headless=False, accept_downloads=False)
            try:
                page = context.pages[0] if context.pages else await context.new_page()
                # 专用配置可能尚未登录；只在当前可见 Chrome 手动登录，绝不复制其他浏览器凭据。
                await page.goto(LIST_URL, wait_until="domcontentloaded", timeout=45000)
                try:
                    await page.locator("#pdd-app-skeleton-main-content").wait_for(timeout=5000)
                except Exception:
                    print("请在新开的专用 Chrome 窗口登录拼多多并进入商品后台；完成后回到终端按 Enter。", flush=True)
                    await asyncio.to_thread(input, "登录完成后按 Enter 继续：")
                    await page.goto(LIST_URL, wait_until="domcontentloaded", timeout=45000)
                    await page.locator("#pdd-app-skeleton-main-content").wait_for(timeout=30000)
                await _check_seller_page(page)
                await _pause()
                if args.all:
                    current_response = await _select_all_and_hundred(page)
                    stable_total = current_response.get("total")
                    report["platform_total"] = stable_total
                    detail_page = await context.new_page()
                    seen_products: set[str] = set()
                    expected_page = 1
                    while True:
                        links, page_report, has_next, stable_total = await _verified_page_links(
                            page, current_response, expected_page, seen_products, stable_total
                        )
                        report["platform_total"] = stable_total
                        report["pages"].append(page_report)
                        _save_report(report)
                        for product_id, target in links:
                            await _pause()
                            detail = await _wait_detail_response(detail_page, product_id, args.mall_id, target)
                            row = await _save_product(context, args.mall_id, product_id, target, detail)
                            report["products"].append(row)
                            report["unique_products_read"] = len(report["products"])
                            _save_report(report)
                        if not has_next:
                            break
                        if len(links) != 100:
                            raise CollectionError("页面声明存在下一页但本页并非100条，范围未完整")
                        await _pause()
                        next_button = page.locator("#pdd-app-skeleton-main-content a[rel=next],#pdd-app-skeleton-main-content button[aria-label=下一页],#pdd-app-skeleton-main-content [role=button][aria-label=下一页],#pdd-app-skeleton-main-content li[title=下一页]").first
                        current_response = await _read_list_response(page, trigger=next_button.click)
                        if current_response.get("total") is not None and stable_total is not None and current_response["total"] != stable_total:
                            raise CollectionError("采集过程中平台商品总数发生变化，停止并报告部分采集")
                        expected_page += 1
                    if stable_total is not None and len(seen_products) != stable_total:
                        raise CollectionError(f"商品总数与实际去重数不一致：{stable_total} != {len(seen_products)}")
                else:
                    product_id, target = product_link(args.url)
                    detail_page = page
                    await _pause()
                    detail = await _wait_detail_response(detail_page, product_id, args.mall_id, target)
                    row = await _save_product(context, args.mall_id, product_id, target, detail)
                    report["products"].append(row)
                    report["unique_products_read"] = 1
                    _save_report(report)
                report["completion"] = "complete" if all(row["status"] == "complete" for row in report["products"]) else "partial"
            finally:
                await context.close()
    except KeyboardInterrupt:
        report["completion"] = "partial"
        report["failure_reasons"].append("用户中断")
    except Exception as exc:
        report["completion"] = "partial" if report["products"] else "failed"
        report["failure_reasons"].append(str(exc)[:500])
    report["finished_at"] = now_iso()
    _save_report(report)
    print(json.dumps({key: report[key] for key in ("platform_store_id", "platform_total", "unique_products_read", "completion", "failure_reasons")}, ensure_ascii=False, indent=2))
    return 0 if report["completion"] == "complete" else 1


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="通过本机 Chrome 的已登录商家后台只读采集拼多多商品")
    parser.add_argument("--test", action="store_true", help="仅打印运行依赖和输出目录，不启动浏览器")
    group = parser.add_mutually_exclusive_group(required=False)
    group.add_argument("--url", help="原始拼多多后台商品详情链接")
    group.add_argument("--all", action="store_true", help="读取全部商品，每页由后台控件设置为100条")
    parser.add_argument("--mall-id", help="预期拼多多平台店铺ID；每个详情响应均核对")
    args = parser.parse_args()
    if not args.test and not (args.url or args.all):
        parser.error("采集时必须且只能选择 --url 或 --all")
    if not args.test and not args.mall_id:
        parser.error("采集时必须提供 --mall-id")
    if args.mall_id and not re.fullmatch(r"\d{1,25}", args.mall_id):
        parser.error("--mall-id 必须为数字平台店铺ID")
    if args.url:
        try:
            product_link(args.url)
        except CollectionError as exc:
            parser.error(str(exc))
    return args


def main() -> int:
    args = parse_args()
    if args.test:
        print(json.dumps({"playwright_required": True, "chrome_profile": str(ARTIFACTS / "chrome-profile"), "output": str(ARTIFACTS)}, ensure_ascii=False, indent=2))
        return 0
    return asyncio.run(run_collection(args))


if __name__ == "__main__":
    raise SystemExit(main())

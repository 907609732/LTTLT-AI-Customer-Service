import importlib.util
import asyncio
import sys
import tempfile
import unittest
import json
from unittest.mock import AsyncMock, patch
from pathlib import Path


SCRIPT = Path(__file__).with_name("pdd_collect_products.py")
SPEC = importlib.util.spec_from_file_location("pdd_collect_products", SCRIPT)
assert SPEC and SPEC.loader
collector = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = collector
SPEC.loader.exec_module(collector)


def sample_detail():
    return {
        "success": True,
        "error_code": 1000000,
        "result": {
            "goods_id": 994052849469,
            "mall_id": 786642609,
            "goods_name": "小米米家智能门锁NFC卡全球版老人儿童出入便携加密安全手机控制",
            "goods_desc": "小米米家智能门锁 NFC 卡",
            "out_goods_sn": "",
            "carousel_gallery": [
                {"url": f"https://img.pddpic.com/carousel/{i}.jpeg", "is_deleted": None}
                for i in range(1, 11)
            ],
            "detail_gallery": [
                {"url": f"https://img.pddpic.com/detail/{i}.jpeg", "is_deleted": None}
                for i in range(1, 21)
            ],
            "skus": [
                {
                    "sku_id": sku_id,
                    "spec": [{"parent_name": "版本", "spec_name": spec}],
                    "out_sku_sn": merchant,
                    "multi_price": group_price,
                    "price": single_price,
                    "thumb_url": f"https://img.pddpic.com/sku/{sku_id}.jpeg",
                    "quantity": quantity,
                    "is_onsale": 1,
                }
                for sku_id, spec, merchant, group_price, single_price, quantity in [
                    (1953879926783, "单支装", "XM-NFCMKQQT", 3300, 3400, 0),
                    (1953879926784, "两支装", "XM-NFCMKQQT2", 6000, 6100, 0),
                    (1953879926785, "礼盒装", "XM-NFCMKQQT", 9000, 9200, 5),
                ]
            ],
        },
    }


def contains_forbidden_inventory_key(value):
    if isinstance(value, dict):
        return any(
            any(token in "".join(char for char in key.casefold() if char.isalnum()) for token in ("stock", "quantity", "inventory", "isonsale"))
            or contains_forbidden_inventory_key(item)
            for key, item in value.items()
        )
    if isinstance(value, list):
        return any(contains_forbidden_inventory_key(item) for item in value)
    return False


class PddCollectorTests(unittest.TestCase):
    def test_detail_identity_and_stock_are_not_exported(self):
        source = sample_detail()
        source["result"]["service_commitments"] = {
            "shipping": {"promise": "24小时发货", "stock_quantity": 22},
            "after_sale": [{"is_onsale": 1, "text": "支持退换"}],
        }
        payload = collector.live_detail_payload(source, "994052849469", "786642609")
        package, pending = collector.project_product(
            payload,
            "994052849469",
            "786642609",
            "https://mms.pinduoduo.com/goods/goods_detail?goods_id=994052849469&page_num=12",
        )
        info = package["product_info"]
        self.assertEqual(package["schema_version"], 1)
        self.assertEqual(package["platform_store_id"], "786642609")
        self.assertEqual(info["product_id"], "994052849469")
        self.assertEqual([len(info[name]) for name in ("carousel_images", "detail_images", "sku_images")], [10, 20, 3])
        self.assertEqual(info["carousel_images"][0]["image_path"], None)
        self.assertEqual(info["carousel_images"][0]["description"], "暂未进行AI训练")
        self.assertEqual(info["carousel_images"][0]["position"], 1)
        self.assertEqual(info["detail_images"][-1]["position"], 20)
        self.assertEqual(info["sku_images"][0]["sku_id"], "1953879926783")
        self.assertEqual(info["skus"][0]["prices"]["group_yuan"], "33.00")
        self.assertEqual(info["skus"][0]["prices"]["single_yuan"], "34.00")
        # 未经页面/补充响应核对的假定字段，不再冒充已采集服务承诺。
        self.assertEqual(info["service_commitments"], [])
        self.assertEqual(info["collection_coverage"]["services"]["status"], "unavailable")
        self.assertEqual(len(pending), 33)
        self.assertFalse(contains_forbidden_inventory_key(package))

    def test_metadata_browser_dom_and_projection_share_desktop_fixture(self):
        from playwright.sync_api import sync_playwright
        fixture = json.loads((collector.ROOT / "tests/fixtures/knowledge-ingestion/pdd-product-metadata.json").read_text(encoding="utf-8"))
        expected = fixture["expected"]
        # 全部请求由回环夹具满足，不读取账号、联网或启动付费模型。
        with sync_playwright() as browser_runtime:
            browser = browser_runtime.chromium.launch(channel="chrome", headless=True)
            try:
                page = browser.new_page()
                page.route("**/*", lambda route: route.fulfill(status=200, content_type="text/html; charset=utf-8", body=fixture["html"]))
                page.goto("https://mms.pinduoduo.com/goods/goods_detail?goods_id=" + expected["productId"])
                metadata = page.evaluate("(" + collector.METADATA_DOM + ")", expected["productId"])
                facts = {key: value for key, value in metadata.items() if key != "collectionCoverage"}
                self.assertEqual(facts, expected)
                self.assertTrue(all(row["status"] == "captured" for row in metadata["collectionCoverage"].values()))
            finally:
                browser.close()
        result = sample_detail()["result"]
        result.update(goods_name=expected["title"], goods_desc=expected["description"], cats=expected["categoryPath"])
        evidence = {"propertiesReady": True, "attributes": expected["attributes"], "shippingReady": True, "templateName": expected["shipping"]["templateName"], "paidGroups": 2}
        merged = collector.merge_metadata(result, metadata, evidence)
        package, _ = collector.project_product(result, expected["productId"], "786642609", "https://mms.pinduoduo.com/goods/goods_detail?goods_id=" + expected["productId"], merged)
        info = package["product_info"]
        self.assertEqual(len(info["shipping"]["free_regions"]), 29)
        self.assertEqual(len(info["service_commitments"]), 8)
        self.assertEqual(info["shipping"]["paid_rules"][0]["rule_text"], expected["shipping"]["paidRules"][0]["ruleText"])
        self.assertFalse(contains_forbidden_inventory_key(package))

    def test_metadata_waiting_empty_and_conflict_are_distinguished(self):
        fixture = json.loads((collector.ROOT / "tests/fixtures/knowledge-ingestion/pdd-product-metadata.json").read_text(encoding="utf-8"))
        page = {**fixture["expected"], "collectionCoverage": {name: {"status": "captured", "source": "page", "reason": ""} for name in ("basic", "attributes", "description", "services", "shipping")}}
        result = sample_detail()["result"]
        result.update(goods_name=page["title"], goods_desc=page["description"], cats=page["categoryPath"])
        missing = collector.merge_metadata(result, page, {})
        self.assertEqual(missing["collectionCoverage"]["attributes"]["status"], "unavailable")
        self.assertEqual(missing["collectionCoverage"]["shipping"]["status"], "unavailable")
        page["attributes"] = []
        empty = collector.merge_metadata(result, page, {"propertiesReady": True, "attributes": []})
        self.assertEqual(empty["collectionCoverage"]["attributes"]["status"], "empty")
        conflict = collector.merge_metadata(result, page, {"propertiesReady": True, "attributes": [], "shippingReady": True, "templateName": "另一模板", "paidGroups": 2})
        self.assertIn("冲突", conflict["collectionCoverage"]["shipping"]["reason"])

    def test_metadata_collection_waits_for_native_supplementary_requests(self):
        import asyncio
        from playwright.async_api import async_playwright
        fixture = json.loads((collector.ROOT / "tests/fixtures/knowledge-ingestion/pdd-product-metadata.json").read_text(encoding="utf-8"))
        expected = fixture["expected"]
        async def check():
            async with async_playwright() as runtime:
                browser = await runtime.chromium.launch(channel="chrome", headless=True)
                try:
                    page = await browser.new_page()
                    core = sample_detail()
                    core["result"].update(goods_name=expected["title"], goods_desc=expected["description"], cats=expected["categoryPath"], cost_template_id=111)
                    async def serve(route):
                        path = collector.urlparse(route.request.url).path
                        if path == "/goods/goods_detail":
                            script = "<script>fetch('" + collector.DETAIL_PATH + "',{method:'POST'});setTimeout(()=>{fetch('/draco-ms/mms/query-goods-property',{method:'POST',body:JSON.stringify({goods_id:'994052849469'})});fetch('/express_inf/cost_template/get_one');fetch('/express_inf/cost_template/queryAllRegion')},350)</script>"
                            await route.fulfill(content_type="text/html; charset=utf-8", body=fixture["html"] + script)
                            return
                        if path == collector.DETAIL_PATH:
                            value = core
                        elif path.endswith("query-goods-property"):
                            value = {"success": True, "result": {"goods_properties": [{"name": "开锁方式", "values": [{"value": value, "unit": ""} for value in expected["attributes"][0]["value"].split("、")]}]}}
                        elif path.endswith("get_one"):
                            value = {"success": True, "result": {"costTemplateId": 111, "costTemplateName": expected["shipping"]["templateName"], "dispatchCost": [{}, {}]}}
                        elif path.endswith("queryAllRegion"):
                            value = {"success": True, "result": [{}]}
                        else:
                            await route.abort()
                            return
                        await route.fulfill(content_type="application/json; charset=utf-8", body=json.dumps(value, ensure_ascii=False))
                    await page.route("**/*", serve)
                    result = await collector._wait_detail_response(page, expected["productId"], "786642609", "https://mms.pinduoduo.com/goods/goods_detail?goods_id=" + expected["productId"])
                    self.assertTrue(all(row["status"] == "captured" for row in result["_text_metadata"]["collectionCoverage"].values()))
                finally:
                    await browser.close()
        asyncio.run(check())

    def test_wrong_shop_or_product_fails_closed(self):
        body = sample_detail()
        with self.assertRaisesRegex(collector.CollectionError, "店铺ID不一致"):
            collector.live_detail_payload(body, "994052849469", "999")
        with self.assertRaisesRegex(collector.CollectionError, "商品编号"):
            collector.live_detail_payload(body, "111111111111", "786642609")

    def test_exact_detail_link_keeps_page_num_and_rejects_cross_origin(self):
        target = "https://mms.pinduoduo.com/goods/goods_detail?goods_id=994052849469&page_num=12"
        product_id, preserved = collector.product_link(target)
        self.assertEqual(product_id, "994052849469")
        self.assertEqual(preserved, target)
        with self.assertRaises(collector.CollectionError):
            collector.product_link("https://example.com/goods/goods_detail?goods_id=994052849469")

    def test_image_cdn_and_magic_are_checked(self):
        self.assertTrue(collector.is_allowed_image_url("https://img.pddpic.com/a.jpeg"))
        self.assertFalse(collector.is_allowed_image_url("http://img.pddpic.com/a.jpeg"))
        self.assertFalse(collector.is_allowed_image_url("https://evil-pddpic.com/a.jpeg"))
        self.assertEqual(collector.image_magic(b"\xff\xd8\xffpayload", "image/jpeg"), ("image/jpeg", ".jpg"))
        with self.assertRaisesRegex(ValueError, "真实位图"):
            collector.image_magic(b"not an image", "image/jpeg")

    def test_list_response_ids_are_unique_and_total_is_projected(self):
        rows = [{"goods_id": str(1000000 + i)} for i in range(100)]
        response = {"success": True, "result": {"goods_list": rows, "total": 120}}
        parsed, total = collector._list_payload(response)
        self.assertEqual(len(collector._list_row_ids(parsed)), 100)
        self.assertEqual(total, 120)
        rows[-1] = rows[0]
        with self.assertRaisesRegex(collector.CollectionError, "重复"):
            collector._list_row_ids(rows)

    def test_100_item_page_followed_by_remainder_page(self):
        class Body:
            async def inner_text(self, timeout):
                return ""

        class Page:
            url = "https://mms.pinduoduo.com/goods/goods_list"

            def __init__(self, items, page_number):
                self.items = items
                self.page_number = page_number

            def locator(self, selector):
                return Body()

            async def evaluate(self, _script):
                return {
                    "items": self.items,
                    "total": 107,
                    "page": self.page_number,
                    "pageSize": "100条/页",
                    "allSelected": True,
                    "hasNext": self.page_number == 1,
                }

        # 用两页夹具验证首屏100条、末页余数、顺序和跨页去重规则。
        product_ids = [str(1000000 + index) for index in range(107)]
        seen = set()

        def rows(ids):
            return [
                {
                    "id": product_id,
                    "title": f"商品 {product_id}",
                    "href": f"https://mms.pinduoduo.com/goods/goods_detail?goods_id={product_id}&page_num={page_number}",
                }
                for page_number, product_id in enumerate(ids, start=1)
            ]

        first_ids = product_ids[:100]
        first_response = {"ids": first_ids, "total": 107, "page": 1, "page_size": 100}
        first, first_report, first_has_next, total = asyncio.run(
            collector._verified_page_links(Page(rows(first_ids), 1), first_response, 1, seen, 107)
        )
        self.assertEqual(len(first), 100)
        self.assertTrue(first_has_next)
        self.assertEqual(first_report["page"], 1)
        self.assertEqual(total, 107)

        last_ids = product_ids[100:]
        last_response = {"ids": last_ids, "total": 107, "page": 2, "page_size": 100}
        last, last_report, last_has_next, total = asyncio.run(
            collector._verified_page_links(Page(rows(last_ids), 2), last_response, 2, seen, total)
        )
        self.assertEqual([entry[0] for entry in first + last], product_ids)
        self.assertEqual(len(last), 7)
        self.assertFalse(last_has_next)
        self.assertEqual(last_report["page"], 2)
        self.assertEqual(total, len(seen))

    def test_conflicting_platform_totals_fail_closed(self):
        response = {"success": True, "result": {"goods_list": [{"goods_id": "123456"}], "total": 26}, "total_count": 27}
        with self.assertRaisesRegex(collector.CollectionError, "冲突"):
            collector._list_payload(response)

    def test_failed_list_response_reports_only_redacted_shape(self):
        response = {
            "success": False,
            "error_code": 9001,
            "result": {"goods_list": [{"goods_id": "1234567", "goods_name": "不应写入诊断的商品名"}]},
        }
        with self.assertRaises(collector.CollectionError) as caught:
            collector._list_payload(response)
        self.assertIn('"error_code": 9001', str(caught.exception))
        self.assertIn('"result_keys": ["goods_list"]', str(caught.exception))
        self.assertNotIn("不应写入诊断的商品名", str(caught.exception))

    def test_platform_auth_challenge_is_not_treated_as_a_list_response(self):
        with self.assertRaisesRegex(collector.CollectionError, "54001 verifyAuthToken"):
            collector._list_payload({"error_code": 54001, "result": {"verifyAuthToken": {}}})

    def test_conflicting_request_page_metadata_fails_closed(self):
        class Request:
            post_data_json = {"page": 1, "page_num": 2, "page_size": 100}

        with self.assertRaisesRegex(collector.CollectionError, "页码字段互相冲突"):
            collector._list_request_meta(Request())

    def test_random_wait_uses_the_required_three_to_four_and_half_second_range(self):
        with patch.object(collector.random, "uniform", return_value=3.25) as uniform:
            with patch.object(collector.asyncio, "sleep", new_callable=AsyncMock) as sleep:
                asyncio.run(collector._pause())
        uniform.assert_called_once_with(3.0, 4.5)
        sleep.assert_awaited_once_with(3.25)

    def test_atomic_write_replaces_bytes_from_a_previous_collection(self):
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "carousel_01.jpg"
            target.write_bytes(b"old image")
            collector._atomic_write(target, b"new verified image")
            self.assertEqual(target.read_bytes(), b"new verified image")


if __name__ == "__main__":
    unittest.main(verbosity=2)

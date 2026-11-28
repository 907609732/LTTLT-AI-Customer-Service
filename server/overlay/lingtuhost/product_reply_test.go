package lingtuhost

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/lingtu"
	"github.com/QuantumNous/new-api/model"
	"github.com/gin-gonic/gin"
)

func TestLingtuProductReplyStages(t *testing.T) {
	db, h, token, engine, _ := newContextPolicyChat(t)
	policy := lingtu.DefaultTrialPolicy()
	// 一个隔离用例覆盖多个模型阶段，单独提高每分钟调用上限以免越过默认准入策略。
	policy.RequestsPerMinute = 20
	encodedPolicy, _ := json.Marshal(policy)
	if err := db.Create(&lingtu.ManagedSetting{Name: "trial_policy", Value: string(encodedPolicy)}).Error; err != nil {
		t.Fatal(err)
	}
	official := "https://api.deepseek.com"
	if err := db.Model(&model.Channel{}).Where("name = ?", "lingtu-deepseek").Update("base_url", official).Error; err != nil {
		t.Fatal(err)
	}
	if err := lingtu.NewTrialStore(db).Grant(99, time.Now(), 10, time.Hour); err != nil {
		t.Fatal(err)
	}
	var providerRounds atomic.Int32
	var holdFinish chan struct{}
	var reachedFinish chan struct{}
	behavior := "tool"
	engine.POST("/product", h.clientAuth, h.prepareProductReply, func(c *gin.Context) {
		var wire map[string]any
		if err := json.NewDecoder(c.Request.Body).Decode(&wire); err != nil {
			t.Errorf("decode upstream: %v", err)
		}
		providerRounds.Add(1)
		c.Set("lingtu_upstream_started", true)
		c.Set("lingtu_upstream_status", 200)
		c.Set("lingtu_provider_usage_seen", true)
		c.Set("lingtu_provider_usage_known", true)
		c.Set("lingtu_provider_input_tokens", 40)
		c.Set("lingtu_provider_output_tokens", 20)
		finish := wire["tool_choice"] == "none"
		if finish && holdFinish != nil {
			close(reachedFinish)
			<-holdFinish
		}
		if finish {
			messages := wire["messages"].([]any)
			assistant, result := messages[len(messages)-2].(map[string]any), messages[len(messages)-1].(map[string]any)
			calls := assistant["tool_calls"].([]any)
			call := calls[0].(map[string]any)
			if assistant["role"] != "assistant" || result["role"] != "tool" || result["tool_call_id"] != call["id"] {
				t.Errorf("bad tool continuation %v", messages)
			}
		}
		if !finish && behavior == "stock-clarify" {
			messages := wire["messages"].([]any)
			last := messages[len(messages)-1].(map[string]any)
			if last["role"] == "tool" {
				c.JSON(200, gin.H{"choices": []gin.H{{"finish_reason": "stop", "message": gin.H{"content": `{"reply":"请先确认规格。","outcome":"clarify","references":[]}`}}}})
				return
			}
			c.JSON(200, gin.H{"choices": []gin.H{{"finish_reason": "tool_calls",
				"message": gin.H{"content": nil, "tool_calls": []productToolCall{{ID: "stock_clarify", Type: "function",
					Function: productFunction{Name: productStockToolName, Args: `{"product_code":"goods-1"}`}}}}}}})
			return
		}
		if !finish && behavior == "stock" {
			c.JSON(200, gin.H{"choices": []gin.H{{"finish_reason": "tool_calls",
				"message": gin.H{"content": nil, "tool_calls": []productToolCall{{ID: "stock_fixture", Type: "function",
					Function: productFunction{Name: productStockToolName, Args: `{"product_code":"goods-1","sku_id":"sku-single"}`}}}}}}})
			return
		}
		if !finish && behavior == "stock-select" {
			messages := wire["messages"].([]any)
			last := messages[len(messages)-1].(map[string]any)
			id, arguments := "stock_fixture", `{"product_code":"goods-1"}`
			if last["role"] == "tool" {
				id, arguments = "stock_selected", `{"product_code":"goods-1","sku_id":"sku-single"}`
			}
			c.JSON(200, gin.H{"choices": []gin.H{{"finish_reason": "tool_calls",
				"message": gin.H{"content": nil, "tool_calls": []productToolCall{{ID: id, Type: "function",
					Function: productFunction{Name: productStockToolName, Args: arguments}}}}}}})
			return
		}
		if !finish && behavior != "direct" {
			c.JSON(200, gin.H{"choices": []gin.H{{"finish_reason": "tool_calls",
				"message": gin.H{"content": nil, "reasoning_content": "private-reasoning",
					"tool_calls": []productToolCall{{ID: "call_fixture", Type: "function",
						Function: productFunction{Name: productToolName, Args: `{"product_code":"goods-1","fields":["fact"]}`}}}}}}})
			return
		}
		if behavior == "uncertain" {
			c.Set("lingtu_upstream_status", 0)
			c.AbortWithStatus(502)
			return
		}
		content := `{"reply":"适合 M4。","outcome":"reply","references":["entry-1"]}`
		if behavior == "direct" {
			content = `{"reply":"您好。","outcome":"reply","references":[]}`
		} else if behavior == "stock" || behavior == "stock-select" {
			content = `{"reply":"缺货。","outcome":"reply","references":["stock-ref"]}`
			if behavior == "stock-select" {
				content = `{"reply":"缺货。","outcome":"reply","references":["stock-ref-selected"]}`
			}
		} else if behavior == "invalid" {
			content = "invalid output"
		}
		c.JSON(200, gin.H{"choices": []gin.H{{"finish_reason": "stop", "message": gin.H{"content": content}}}})
	})
	call := func(body gin.H) *httptest.ResponseRecorder {
		raw, _ := json.Marshal(body)
		request := httptest.NewRequest("POST", "/product", bytes.NewReader(raw))
		request.Header.Set("Authorization", "Bearer "+token)
		response := httptest.NewRecorder()
		engine.ServeHTTP(response, request)
		return response
	}
	messages := []chatMessage{{Role: "user", Content: "M4规格？"}}
	start := func(id string) gin.H {
		return gin.H{"stage": "start", "client_request_id": id, "messages": messages, "product_codes": []string{"goods-1"}, "requires_details": behavior != "direct"}
	}
	finish := func(id string) gin.H {
		return gin.H{"stage": "finish", "client_request_id": id, "messages": messages, "results": []productToolResult{
			{ID: "call_fixture", Content: `{"reference_id":"prod_goods-1","productId":"goods-1","title":"M4","category":null,"attributes":{},"serviceCommitments":{},"shipping":null,"skus":[],"capturedAt":"2026-11-25 21:00","isAudited":false,"evidence":[{"id":"entry-1","field":"fact","answer":"适合 M4"}]}`},
		}}
	}
	quota := func(used, reserved int) {
		t.Helper()
		state, err := lingtu.NewBillingStore(db).Quota(99, time.Now())
		if err != nil || state.Trial.Used != used || state.Trial.Reserved != reserved {
			t.Fatalf("quota: %+v, error=%v, want %d/%d", state, err, used, reserved)
		}
	}
	assertCode := func(rec *httptest.ResponseRecorder, code int) {
		t.Helper()
		if rec.Code != code {
			t.Fatalf("want %d, got %d %s", code, rec.Code, rec.Body.String())
		}
	}
	behavior = "direct"
	direct := "d1111111-1111-4111-8111-111111111111"
	assertCode(call(start(direct)), 200)
	quota(1, 0)
	assertCode(call(start(direct)), 200)
	if providerRounds.Load() != 1 {
		t.Fatal("direct replay called provider")
	}

	behavior = "tool"
	id := "e1111111-1111-4111-8111-111111111111"
	first := call(start(id))
	assertCode(first, 200)
	quota(1, 1)
	if !strings.Contains(first.Body.String(), "call_fixture") || strings.Contains(first.Body.String(), "private-reasoning") {
		t.Fatalf("tool projection: %s", first.Body.String())
	}
	assertCode(call(start(id)), 200)
	bad := finish(id)
	bad["messages"] = []chatMessage{{Role: "user", Content: "不同消息"}}
	assertCode(call(bad), 409)

	holdFinish, reachedFinish = make(chan struct{}), make(chan struct{})
	var wait sync.WaitGroup
	var final *httptest.ResponseRecorder
	wait.Go(func() { final = call(finish(id)) })
	select {
	case <-reachedFinish:
		replay := call(finish(id))
		assertCode(replay, 409)
	case <-time.After(3 * time.Second):
		close(holdFinish)
		wait.Wait()
		t.Fatalf("finish never reached upstream: %v", final)
	}
	close(holdFinish)
	wait.Wait()
	holdFinish = nil
	assertCode(final, 200)
	assertCode(call(finish(id)), 200)
	quota(2, 0)
	if providerRounds.Load() != 3 {
		t.Fatal("concurrent continuation or replay called provider twice")
	}

	behavior = "stock"
	stockID := "f1111111-1111-4111-8111-111111111111"
	assertCode(call(start(stockID)), 200)
	quota(2, 1)
	stockFinish := gin.H{"stage": "finish", "client_request_id": stockID, "messages": messages,
		"results": []productToolResult{{ID: "stock_fixture", Content: `{"product_code":"goods-1","status":"ok","sku_id":"sku-single","specification":"包装：单支装","quantity":0,"is_onsale":1,"checked_at":` + fmt.Sprint(time.Now().UnixMilli()) + `,"reference_id":"stock-ref"}`}}}
	assertCode(call(stockFinish), 200)
	quota(3, 0)
	if providerRounds.Load() != 5 {
		t.Fatal("stock tool should use two model calls and one reply charge")
	}
	var stockUsage []managedUsage
	if err := db.Where("user_id = ? AND parent_request_id = ?", 99, stockID).Find(&stockUsage).Error; err != nil || len(stockUsage) != 2 {
		t.Fatalf("stock usage: %+v, %v", stockUsage, err)
	}

	behavior = "stock-select"
	selectID := "a1111111-1111-4111-8111-111111111111"
	assertCode(call(start(selectID)), 200)
	listed := gin.H{"stage": "continue", "client_request_id": selectID, "messages": messages,
		"results": []productToolResult{{ID: "stock_fixture", Content: `{"product_code":"goods-1","product_name":"商品","status":"select_sku","options":[{"sku_id":"sku-single","specification":"包装：单支装"},{"sku_id":"sku-double","specification":"包装：双支装"}]}`}}}
	continued := call(listed)
	assertCode(continued, 200)
	if !strings.Contains(continued.Body.String(), "stock_selected") {
		t.Fatalf("expected second SKU tool call: %s", continued.Body.String())
	}
	selected := gin.H{"stage": "finish", "client_request_id": selectID, "messages": messages,
		"results": []productToolResult{{ID: "stock_selected", Content: `{"product_code":"goods-1","status":"ok","sku_id":"sku-single","specification":"包装：单支装","quantity":0,"is_onsale":1,"checked_at":` + fmt.Sprint(time.Now().UnixMilli()) + `,"reference_id":"stock-ref-selected"}`}}}
	assertCode(call(selected), 200)
	quota(4, 0)
	if providerRounds.Load() != 8 {
		t.Fatalf("stock SKU selection should use three model calls and one reply charge; calls=%d", providerRounds.Load())
	}
	var selectionUsage []managedUsage
	if err := db.Where("user_id = ? AND parent_request_id = ?", 99, selectID).Find(&selectionUsage).Error; err != nil || len(selectionUsage) != 3 {
		t.Fatalf("three-stage stock usage: %+v, %v", selectionUsage, err)
	}

	behavior = "stock-clarify"
	clarifyID := "b1111111-1111-4111-8111-111111111111"
	assertCode(call(start(clarifyID)), 200)
	clarifyContinue := gin.H{"stage": "continue", "client_request_id": clarifyID, "messages": messages,
		"results": []productToolResult{{ID: "stock_clarify", Content: `{"product_code":"goods-1","product_name":"商品","status":"select_sku","options":[{"sku_id":"sku-single","specification":"包装：单支装"},{"sku_id":"sku-double","specification":"包装：双支装"}]}`}}}
	clarified := call(clarifyContinue)
	assertCode(clarified, 200)
	var clarifyResponse struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
	}
	if json.Unmarshal(clarified.Body.Bytes(), &clarifyResponse) != nil || len(clarifyResponse.Choices) != 1 ||
		!strings.Contains(clarifyResponse.Choices[0].Message.Content, `"outcome":"clarify"`) {
		t.Fatalf("continue clarification: %s", clarified.Body.String())
	}
	quota(5, 0)
	var clarifyUsage []managedUsage
	if err := db.Where("user_id = ? AND parent_request_id = ?", 99, clarifyID).Find(&clarifyUsage).Error; err != nil || len(clarifyUsage) != 2 {
		t.Fatalf("clarification should settle after two model stages: %+v, %v", clarifyUsage, err)
	}
	var usage []managedUsage
	if err := db.Where("user_id = ? AND parent_request_id = ?", 99, id).Find(&usage).Error; err != nil || len(usage) != 2 || usage[0].InputTokens != 40 || usage[1].InputTokens != 40 {
		t.Fatalf("usage: %+v, %v", usage, err)
	}
}

func TestProductDetailStructuredAndLegacyResults(t *testing.T) {
	base := `{"reference_id":"prod_p1","productId":"p1","title":"NFC卡","category":null,"attributes":{},"serviceCommitments":{},"shipping":{"templateName":"按区域","defaultFree":null,"freeRegions":null,"paidRules":null,"excludedRegions":["香港"]},"skus":[{"skuId":"sku1","spec":"单支装","merchantCode":"code","price":"33.00"}],"capturedAt":"2026-11-25 21:00","isAudited":true}`
	for _, test := range []struct {
		name    string
		content string
		valid   bool
		ref     string
		status  string
	}{
		{"audited", base, true, "prod_p1", "found"},
		{"unaudited", strings.Replace(base, `"isAudited":true`, `"isAudited":false`, 1), true, "", "missing"},
		{"cross-product", strings.Replace(base, `"productId":"p1"`, `"productId":"other"`, 1), false, "", ""},
		{"wrong-reference", strings.Replace(base, `prod_p1`, `prod_other`, 1), false, "", ""},
		{"missing-audit", strings.Replace(base, `,"isAudited":true`, ``, 1), false, "", ""},
		{"bad-price", strings.Replace(base, `33.00`, `unknown`, 1), false, "", ""},
		{"unknown-field", strings.Replace(base, `"isAudited":true`, `"isAudited":true,"stock":99`, 1), false, "", ""},
		{"legacy", `{"product_code":"p1","status":"found","evidence":[{"id":"e1","field":"fact","answer":"已审核说明"}]}`, true, "", "found"},
	} {
		t.Run(test.name, func(t *testing.T) {
			detail, ref, valid := readProductDetailResult(test.content, "p1")
			if valid != test.valid || (valid && (ref != test.ref || detail.Status != test.status)) {
				t.Fatalf("result valid=%v ref=%q status=%q", valid, ref, detail.Status)
			}
		})
	}
}

func TestProductReplyContinueAcceptsOnlyListedSKU(t *testing.T) {
	listed := productToolResult{ID: "stock_fixture", Content: `{"product_code":"goods-1","product_name":"商品","status":"select_sku","options":[{"sku_id":"sku-single","specification":"包装：单支装"},{"sku_id":"sku-double","specification":"包装：双支装"}]}`}
	priorCall := productToolCall{ID: listed.ID, Type: "function", Function: productFunction{Name: productStockToolName, Args: `{"product_code":"goods-1"}`}}
	for _, test := range []struct {
		name string
		sku  string
		want bool
	}{{name: "listed SKU", sku: "sku-single", want: true}, {name: "unlisted SKU", sku: "sku-missing", want: false}} {
		t.Run(test.name, func(t *testing.T) {
			call := productToolCall{ID: "stock_selected", Type: "function", Function: productFunction{Name: productStockToolName, Args: `{"product_code":"goods-1","sku_id":"` + test.sku + `"}`}}
			raw, err := json.Marshal(gin.H{"choices": []gin.H{{"finish_reason": "tool_calls", "message": gin.H{"tool_calls": []productToolCall{call}}}}})
			if err != nil {
				t.Fatal(err)
			}
			p := &productRound{request: productRequest{Stage: "continue", Results: []productToolResult{listed}}, calls: []productToolCall{priorCall}}
			_, hasTools := p.sanitize(raw, "deepseek-flash", &managedTokenUsage{}, nil)
			if hasTools != test.want {
				t.Fatalf("sanitize accepted=%t want=%t", hasTools, test.want)
			}
		})
	}
}

func TestLingtuProductReplyValidationAndRecovery(t *testing.T) {
	db, h, token, engine, _ := newContextPolicyChat(t)
	if err := db.Model(&model.Channel{}).Where("name = ?", "lingtu-deepseek").Update("base_url", "https://api.deepseek.com").Error; err != nil {
		t.Fatal(err)
	}
	if err := lingtu.NewTrialStore(db).Grant(99, time.Now(), 20, time.Hour); err != nil {
		t.Fatal(err)
	}
	policy := lingtu.DefaultTrialPolicy()
	policy.RequestsPerMinute = 12
	encodedPolicy, _ := json.Marshal(policy)
	if err := db.Create(&lingtu.ManagedSetting{Name: "trial_policy", Value: string(encodedPolicy)}).Error; err != nil {
		t.Fatal(err)
	}
	mode := "tool"
	engine.POST("/product", h.clientAuth, h.prepareProductReply, func(c *gin.Context) {
		c.Set("lingtu_upstream_started", true)
		c.Set("lingtu_upstream_status", 200)
		switch mode {
		case "tool":
			c.JSON(200, gin.H{"choices": []productChoice{{Finish: "tool_calls", Message: struct {
				Content *string           `json:"content"`
				Calls   []productToolCall `json:"tool_calls"`
			}{Calls: []productToolCall{{ID: "lookup", Type: "function", Function: productFunction{Name: productToolName, Args: `{"product_code":"product","fields":["fact"]}`}}}}}}})
		case "bad":
			c.JSON(200, gin.H{"choices": []gin.H{{"finish_reason": "stop", "message": gin.H{"content": "broken"}}}})
		default:
			c.Set("lingtu_upstream_status", 0)
			c.AbortWithStatus(502)
		}
	})
	call := func(stage, id string) int {
		data := gin.H{"stage": stage, "client_request_id": id}
		if stage != "cancel" {
			data["messages"] = []chatMessage{{Role: "user", Content: "规格？"}}
		}
		if stage == "start" {
			data["product_codes"], data["requires_details"] = []string{"product"}, true
		}
		if stage == "finish" {
			data["results"] = []productToolResult{{ID: "lookup", Content: `{"product_code":"product","status":"missing","evidence":[]}`}}
		}
		raw, _ := json.Marshal(data)
		request := httptest.NewRequest("POST", "/product", bytes.NewReader(raw))
		request.Header.Set("Authorization", "Bearer "+token)
		response := httptest.NewRecorder()
		engine.ServeHTTP(response, request)
		return response.Code
	}
	wantStatus := func(stage, id string, status int) {
		t.Helper()
		if got := call(stage, id); got != status {
			t.Fatalf("%s/%s: %d != %d", stage, id, got, status)
		}
	}
	quota := func(reserved int) {
		t.Helper()
		state, err := lingtu.NewBillingStore(db).Quota(99, time.Now())
		if err != nil || state.Trial.Used != 0 || state.Trial.Reserved != reserved {
			t.Fatalf("quota: %+v, %v", state, err)
		}
	}
	const canceled = "a1111111-1111-4111-8111-111111111111"
	wantStatus("start", canceled, 200)
	quota(1)
	wantStatus("cancel", canceled, 200)
	quota(0)

	const expired = "b1111111-1111-4111-8111-111111111111"
	wantStatus("start", expired, 200)
	if err := db.Model(&managedProductReply{}).Where("request_id = ?", expired).Update("await_until", time.Now().Add(-time.Second).Unix()).Error; err != nil {
		t.Fatal(err)
	}
	if err := recoverProductReplies(db, true); err != nil {
		t.Fatal(err)
	}
	quota(0)
	wantStatus("finish", expired, 409)

	const failed = "c1111111-1111-4111-8111-111111111111"
	wantStatus("start", failed, 200)
	mode = "bad"
	wantStatus("finish", failed, 503)
	quota(0)

	const uncertain = "b2111111-1111-4111-8111-111111111111"
	mode = "tool"
	wantStatus("start", uncertain, 200)
	mode = "uncertain"
	wantStatus("finish", uncertain, 503)
	quota(1)
	wantStatus("cancel", uncertain, 200)
	quota(1)
	wantStatus("finish", uncertain, 503)
}

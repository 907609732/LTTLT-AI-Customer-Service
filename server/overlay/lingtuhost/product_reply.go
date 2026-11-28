package lingtuhost

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/lingtu"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/tokenkit"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const productToolName = "get_product_detail"
const productStockToolName = "get_product_stock"
const productFinishPrefix = "product_finish_"
const productContinuePrefix = "product_continue_"
const productHistoryPrefix = "product_history_"
const productWait = time.Minute
const productReplayWindow = 15 * time.Minute

var productUUID = regexp.MustCompile("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
var productCallID = regexp.MustCompile("^[a-zA-Z0-9_-]{1,128}$")
var productSnapshotPrice = regexp.MustCompile(`^\d+(?:\.\d+)?$`)

// Store digests and stage identity durably; provider output lives only in the existing encrypted result cache.
type managedProductReply struct {
	UserID         int    `gorm:"primaryKey;autoIncrement:false"`
	RequestID      string `gorm:"type:varchar(128);primaryKey"`
	SessionID      string `gorm:"type:varchar(128);not null"`
	State          string `gorm:"type:varchar(16);not null;index"`
	StartDigest    string `gorm:"type:varchar(64);not null"`
	BaseDigest     string `gorm:"type:varchar(64);not null"`
	FinishDigest   string `gorm:"type:varchar(64)"`
	ContinueDigest string `gorm:"type:varchar(64)"`
	ActiveStage    string `gorm:"type:varchar(16)"`
	Admission      string `gorm:"type:varchar(64);not null"`
	AwaitUntil     int64  `gorm:"index"`
}

func (managedProductReply) TableName() string { return "lingtu_product_replies" }

type productToolArgs struct {
	Code          string   `json:"product_code"`
	Fields        []string `json:"fields,omitempty"`
	SKU           string   `json:"sku_id,omitempty"`
	Specification string   `json:"specification,omitempty"`
}

type productFunction struct {
	Name string `json:"name"`
	Args string `json:"arguments"`
}

type productToolCall struct {
	ID       string          `json:"id"`
	Type     string          `json:"type"`
	Function productFunction `json:"function"`
}

type productToolResult struct {
	ID      string `json:"tool_call_id"`
	Content string `json:"content"`
}

type productEvidence struct {
	ID       string `json:"id"`
	Field    string `json:"field"`
	Question string `json:"question,omitempty"`
	Answer   string `json:"answer"`
}

type productDetailEvidence struct {
	Code     string            `json:"product_code"`
	SKU      string            `json:"sku_id,omitempty"`
	Status   string            `json:"status"`
	Evidence []productEvidence `json:"evidence"`
}

// 新客户端投影平台商品快照，旧客户端仍可回传审核证据协议。
func readProductDetailResult(content, code string) (productDetailEvidence, string, bool) {
	var legacy productDetailEvidence
	if decodeProductJSON([]byte(content), &legacy) == nil {
		return legacy, "", legacy.Code == code
	}
	var result struct {
		Reference  string            `json:"reference_id"`
		ProductID  string            `json:"productId"`
		Title      string            `json:"title"`
		Category   *string           `json:"category"`
		Attributes map[string]string `json:"attributes"`
		Services   map[string]string `json:"serviceCommitments"`
		Shipping   *struct {
			Template    *string  `json:"templateName"`
			DefaultFree *bool    `json:"defaultFree"`
			Free        []string `json:"freeRegions"`
			Paid        []string `json:"paidRules"`
			Excluded    []string `json:"excludedRegions"`
		} `json:"shipping"`
		SKUs []struct {
			ID           string  `json:"skuId"`
			Spec         string  `json:"spec"`
			MerchantCode string  `json:"merchantCode"`
			Price        *string `json:"price"`
		} `json:"skus"`
		CapturedAt *string           `json:"capturedAt"`
		Audited    *bool             `json:"isAudited"`
		Evidence   []productEvidence `json:"evidence,omitempty"`
		Status     string            `json:"status,omitempty"`
	}
	if decodeProductJSON([]byte(content), &result) != nil || result.ProductID != code ||
		result.Reference != "prod_"+code || !productIdentifier(code) || result.Audited == nil ||
		result.Attributes == nil || result.Services == nil || result.SKUs == nil ||
		len(result.Title) > 2000 || len(result.Attributes) > 200 || len(result.Services) > 100 || len(result.SKUs) > 1000 {
		return legacy, "", false
	}
	if result.CapturedAt != nil {
		if _, err := time.Parse("2006-01-02 15:04", *result.CapturedAt); err != nil {
			return legacy, "", false
		}
	}
	seen := make(map[string]bool)
	for _, sku := range result.SKUs {
		if !productIdentifier(sku.ID) || seen[sku.ID] || (sku.Price != nil && !productSnapshotPrice.MatchString(*sku.Price)) {
			return legacy, "", false
		}
		seen[sku.ID] = true
	}
	legacy = productDetailEvidence{Code: code, Status: result.Status, Evidence: result.Evidence}
	if legacy.Status == "" {
		legacy.Status = "found"
		if !*result.Audited && len(result.Evidence) == 0 {
			legacy.Status = "missing"
		}
	}
	if *result.Audited {
		if result.CapturedAt == nil || result.Status != "" {
			return legacy, "", false
		}
		return legacy, result.Reference, true
	}
	return legacy, "", true
}

type productRequest struct {
	ID              string              `json:"client_request_id"`
	Stage           string              `json:"stage"`
	Messages        []chatMessage       `json:"messages"`
	Codes           []string            `json:"product_codes"`
	Results         []productToolResult `json:"results"`
	RequiresDetails *bool               `json:"requires_details"`
}

type productRound struct {
	request         productRequest
	row             managedProductReply
	digest          string
	calls           []productToolCall
	priorCalls      []productToolCall
	priorResults    []productToolResult
	references      map[string]bool
	requiredOutcome string
}

func productHash(value any) string {
	data, _ := json.Marshal(value)
	hash := sha256.Sum256(data)
	return hex.EncodeToString(hash[:])
}

func decodeProductJSON(data []byte, dst any) error {
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(dst); err != nil {
		return err
	}
	if decoder.Decode(new(any)) != io.EOF {
		return errors.New("trailing product JSON")
	}
	return nil
}

func parseProductRequest(body io.Reader) (productRequest, error) {
	var req productRequest
	data, err := io.ReadAll(io.LimitReader(body, 128*1024+1))
	invalid := errors.New("invalid product request")
	if err != nil || len(data) > 128*1024 || decodeProductJSON(data, &req) != nil || !productUUID.MatchString(req.ID) {
		return req, invalid
	}
	if req.Stage == "cancel" {
		if req.Messages != nil || req.Codes != nil || req.Results != nil || req.RequiresDetails != nil {
			return req, invalid
		}
		return req, nil
	}
	if len(req.Messages) == 0 || len(req.Messages) > 60 || req.Messages[len(req.Messages)-1].Role != "user" {
		return req, invalid
	}
	for _, m := range req.Messages {
		if _, ok := m.Content.(string); !ok || (m.Role != "system" && m.Role != "user" && m.Role != "assistant") {
			return req, invalid
		}
	}
	switch req.Stage {
	case "start":
		if req.Codes == nil || len(req.Codes) > 5 || req.Results != nil || req.RequiresDetails == nil {
			return req, invalid
		}
		seen := make(map[string]bool)
		for _, code := range req.Codes {
			if strings.TrimSpace(code) != code || !productIdentifier(code) || seen[code] {
				return req, invalid
			}
			seen[code] = true
		}
	case "finish":
		if req.Codes != nil || req.RequiresDetails != nil || len(req.Results) < 1 || len(req.Results) > 2 {
			return req, invalid
		}
		for _, result := range req.Results {
			if !productCallID.MatchString(result.ID) || result.Content == "" || len(result.Content) > 32*1024 {
				return req, invalid
			}
		}
	case "continue":
		if req.Codes != nil || req.RequiresDetails != nil || len(req.Results) != 1 {
			return req, invalid
		}
		for _, result := range req.Results {
			if !productCallID.MatchString(result.ID) || result.Content == "" || len(result.Content) > 32*1024 {
				return req, invalid
			}
		}
	default:
		return req, invalid
	}
	return req, nil
}

func productIdentifier(value string) bool {
	return strings.TrimSpace(value) != "" && utf8.RuneCountInString(value) <= 200
}

func productArgs(call productToolCall) (productToolArgs, bool) {
	var args productToolArgs
	if call.Type != "function" || !productCallID.MatchString(call.ID) || len(call.Function.Args) > 2048 ||
		decodeProductJSON([]byte(call.Function.Args), &args) != nil || !productIdentifier(args.Code) {
		return args, false
	}
	switch call.Function.Name {
	case productToolName:
		if args.SKU != "" || args.Specification != "" || len(args.Fields) < 1 || len(args.Fields) > 3 {
			return args, false
		}
		for _, field := range args.Fields {
			if field != "fact" && field != "price" {
				return args, false
			}
		}
	case productStockToolName:
		if len(args.Fields) != 0 || (args.SKU != "" && args.Specification != "") || len(args.Specification) > 1000 ||
			(args.SKU != "" && !productIdentifier(args.SKU)) {
			return args, false
		}
	default:
		return args, false
	}
	return args, true
}

func productChannel(channel model.Channel) bool {
	u, err := url.Parse(channel.GetBaseURL())
	return err == nil && channel.Models == "deepseek-flash" &&
		(channel.Type == constant.ChannelTypeOpenAI || channel.Type == constant.ChannelTypeDeepSeek) &&
		u.Scheme == "https" && u.Host == "api.deepseek.com" && u.User == nil && u.RawQuery == "" && u.Fragment == "" &&
		(u.Path == "" || u.Path == "/" || u.Path == "/v1" || u.Path == "/v1/")
}

func productTools() []gin.H {
	return []gin.H{{"type": "function", "function": gin.H{
		"name": productToolName, "description": "查询候选商品属性、服务承诺、配送、SKU及采集价格快照，附审核状态和已审核问答；实时库存使用 get_product_stock",
		"parameters": gin.H{"type": "object", "required": []string{"product_code", "fields"}, "additionalProperties": false,
			"properties": gin.H{"product_code": gin.H{"type": "string"}, "fields": gin.H{"type": "array",
				"items": gin.H{"type": "string", "enum": []string{"fact", "price"}}}}},
	}}, {"type": "function", "function": gin.H{
		"name": productStockToolName, "description": "只读查询本轮候选拼多多商品的实时SKU库存；未知规格时返回规格选项",
		"parameters": gin.H{"type": "object", "required": []string{"product_code"}, "additionalProperties": false,
			"properties": gin.H{"product_code": gin.H{"type": "string"}, "sku_id": gin.H{"type": "string"}, "specification": gin.H{"type": "string"}}},
	}}}
}

func (p *productRound) requestID() string {
	if p.request.Stage == "finish" {
		return productFinishPrefix + p.request.ID
	}
	if p.request.Stage == "continue" {
		return productContinuePrefix + p.request.ID
	}
	return p.request.ID
}

func (p *productRound) upstream(body gin.H, messages []chatMessage) {
	// The fixed DeepSeek text channel uses its non-thinking protocol; no reasoning is returned or replayed.
	body["thinking"] = gin.H{"type": "disabled"}
	if p.request.Stage == "start" {
		if len(p.request.Codes) != 0 {
			body["tools"], body["tool_choice"] = productTools(), "auto"
		}
		return
	}
	prompt := make([]any, 0, len(messages)+4)
	for _, message := range messages {
		prompt = append(prompt, message)
	}
	if p.request.Stage == "finish" && len(p.priorCalls) > 0 {
		prompt = append(prompt, gin.H{"role": "assistant", "content": nil, "tool_calls": p.priorCalls})
		for _, result := range p.priorResults {
			prompt = append(prompt, gin.H{"role": "tool", "tool_call_id": result.ID, "content": result.Content})
		}
	}
	prompt = append(prompt, gin.H{"role": "assistant", "content": nil, "tool_calls": p.calls})
	for _, result := range p.request.Results {
		prompt = append(prompt, gin.H{"role": "tool", "tool_call_id": result.ID, "content": result.Content})
	}
	choice := any("none")
	if p.request.Stage == "continue" {
		choice = "auto"
	}
	body["messages"], body["tools"], body["tool_choice"] = prompt, productTools(), choice
}

func (p *productRound) countTokens(modelID string, messages []chatMessage) int {
	tokens := countManagedTextTokens(modelID, messages)
	if len(p.request.Codes) != 0 || p.request.Stage == "finish" || p.request.Stage == "continue" {
		wire := gin.H{}
		p.upstream(wire, nil)
		data, _ := json.Marshal(wire)
		tokens += tokenkit.Estimate(modelID, string(data))
	}
	return tokens
}

type productChoice struct {
	Message struct {
		Content *string           `json:"content"`
		Calls   []productToolCall `json:"tool_calls"`
	} `json:"message"`
	Finish string `json:"finish_reason"`
}

func (p *productRound) sanitize(raw []byte, selected string, usage *managedTokenUsage, secrets []string) ([]byte, bool) {
	var response struct {
		Choices []productChoice `json:"choices"`
	}
	if json.Unmarshal(raw, &response) != nil || len(response.Choices) != 1 {
		return nil, false
	}
	choice := response.Choices[0]
	if choice.Finish == "tool_calls" && (p.request.Stage == "start" || p.request.Stage == "continue") {
		if p.request.Stage == "start" && (len(choice.Message.Calls) < 1 || len(choice.Message.Calls) > 2) {
			return nil, false
		}
		if p.request.Stage == "continue" {
			if len(choice.Message.Calls) != 1 || len(p.calls) != 1 || len(p.request.Results) != 1 ||
				p.calls[0].Function.Name != productStockToolName || p.request.Results[0].ID != p.calls[0].ID {
				return nil, false
			}
			var listed struct {
				Code        string `json:"product_code"`
				ProductName string `json:"product_name"`
				Status      string `json:"status"`
				Options     []struct {
					SKU  string `json:"sku_id"`
					Spec string `json:"specification"`
				} `json:"options"`
			}
			if decodeProductJSON([]byte(p.request.Results[0].Content), &listed) != nil ||
				listed.Code == "" || listed.Status != "select_sku" || len(listed.Options) == 0 {
				return nil, false
			}
			args, valid := productArgs(choice.Message.Calls[0])
			if !valid || choice.Message.Calls[0].Function.Name != productStockToolName || args.Code != listed.Code ||
				(args.SKU == "" && args.Specification == "") {
				return nil, false
			}
			matches := 0
			for _, option := range listed.Options {
				if (args.SKU != "" && args.SKU == option.SKU) ||
					(args.Specification != "" && args.Specification == option.Spec) {
					matches++
				}
			}
			if matches != 1 {
				return nil, false
			}
		}
		codes, ids := make(map[string]bool), make(map[string]bool)
		stockCalls := 0
		for _, call := range choice.Message.Calls {
			args, valid := productArgs(call)
			allowed := p.request.Stage == "start" && containsProductCode(p.request.Codes, args.Code)
			if p.request.Stage == "continue" && len(p.calls) == 1 {
				prior, ok := productArgs(p.calls[0])
				allowed = ok && prior.Code == args.Code
			}
			if !valid || ids[call.ID] || codes[args.Code] || !allowed {
				return nil, false
			}
			if call.Function.Name == productStockToolName {
				stockCalls++
				if stockCalls > 1 || len(choice.Message.Calls) != 1 {
					return nil, false
				}
			}
			for _, secret := range secrets {
				if secret != "" && (strings.Contains(call.ID, secret) || strings.Contains(call.Function.Args, secret)) {
					return nil, false
				}
			}
			ids[call.ID], codes[args.Code] = true, true
		}
		payload := gin.H{"model": selected, "choices": []gin.H{{"index": 0, "finish_reason": "tool_calls",
			"message": gin.H{"role": "assistant", "content": nil, "tool_calls": choice.Message.Calls}}}}
		if usage.Known {
			payload["usage"] = gin.H{"prompt_tokens": usage.Input, "completion_tokens": usage.Output, "total_tokens": usage.Input + usage.Output}
		}
		reply, _ := json.Marshal(payload)
		return reply, true
	}
	if choice.Finish != "stop" || len(choice.Message.Calls) != 0 || choice.Message.Content == nil {
		return nil, false
	}
	var answer struct {
		Reply      string   `json:"reply"`
		Outcome    string   `json:"outcome"`
		References []string `json:"references"`
	}
	if decodeProductJSON([]byte(*choice.Message.Content), &answer) != nil || !effectiveReply(*choice.Message.Content) ||
		strings.TrimSpace(answer.Reply) == "" || utf8.RuneCountInString(answer.Reply) > 2000 ||
		(answer.Outcome != "reply" && answer.Outcome != "clarify" && answer.Outcome != "manual") ||
		answer.References == nil || len(answer.References) > 20 ||
		(p.requiredOutcome != "" && answer.Outcome != p.requiredOutcome) {
		return nil, false
	}
	if answer.Outcome == "reply" && p.request.RequiresDetails != nil && *p.request.RequiresDetails {
		return nil, false
	}
	for _, ref := range answer.References {
		if strings.TrimSpace(ref) == "" || utf8.RuneCountInString(ref) > 205 || !p.references[ref] {
			return nil, false
		}
	}
	if p.request.Stage == "finish" && answer.Outcome == "reply" && len(answer.References) == 0 {
		return nil, false
	}
	reply, _, _, _ := sanitizeManagedResponse(raw, selected, usage, secrets...)
	return reply, false
}

func containsProductCode(codes []string, code string) bool {
	for _, available := range codes {
		if available == code {
			return true
		}
	}
	return false
}

func readProductResult(uid int, id string) ([]byte, error) {
	var result managedResult
	if err := model.DB.Where("user_id = ? AND request_id = ? AND expires_at > ?", uid, id, time.Now().Unix()).First(&result).Error; err != nil {
		return nil, err
	}
	vault, err := lingtu.RuntimeVault()
	if err != nil {
		return nil, err
	}
	return vault.Open(resultContext(uid, id), string(result.Payload))
}

type productToolHistory struct {
	Calls   []productToolCall   `json:"calls"`
	Results []productToolResult `json:"results"`
}

func writeProductHistory(tx *gorm.DB, p *productRound) error {
	id := productHistoryPrefix + p.request.ID
	plain, err := json.Marshal(productToolHistory{Calls: p.calls, Results: p.request.Results})
	if err != nil {
		return err
	}
	vault, err := lingtu.RuntimeVault()
	if err != nil {
		return err
	}
	sealed, err := vault.Seal(resultContext(p.row.UserID, id), plain)
	if err != nil {
		return err
	}
	return tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&managedResult{
		UserID: p.row.UserID, RequestID: id, Digest: productHash(plain), Payload: resultCiphertext(sealed), ExpiresAt: time.Now().Add(productReplayWindow).Unix(),
	}).Error
}

func readProductHistory(uid int, id string) (productToolHistory, error) {
	var history productToolHistory
	raw, err := readProductResult(uid, productHistoryPrefix+id)
	if err != nil {
		return history, err
	}
	if decodeProductJSON(raw, &history) != nil || len(history.Calls) != 1 || len(history.Results) != 1 {
		return productToolHistory{}, errors.New("invalid product tool history")
	}
	return history, nil
}

func (p *productRound) validateResults() bool {
	startID := p.request.ID
	if p.request.Stage == "finish" {
		if continued, err := readProductResult(p.row.UserID, productContinuePrefix+p.request.ID); err == nil {
			var response struct{ Choices []productChoice }
			if json.Unmarshal(continued, &response) != nil || len(response.Choices) != 1 || response.Choices[0].Finish != "tool_calls" {
				return false
			}
			history, err := readProductHistory(p.row.UserID, p.request.ID)
			if err != nil {
				return false
			}
			p.priorCalls, p.priorResults = history.Calls, history.Results
			startID = productContinuePrefix + p.request.ID
		} else if !errors.Is(err, gorm.ErrRecordNotFound) {
			return false
		}
	}
	raw, err := readProductResult(p.row.UserID, startID)
	if err != nil {
		return false
	}
	var initial struct{ Choices []productChoice }
	if json.Unmarshal(raw, &initial) != nil || len(initial.Choices) != 1 {
		return false
	}
	p.calls = initial.Choices[0].Message.Calls
	if len(p.calls) != len(p.request.Results) {
		return false
	}
	for i, result := range p.request.Results {
		args, valid := productArgs(p.calls[i])
		if !valid || result.ID != p.calls[i].ID {
			return false
		}
		if p.calls[i].Function.Name == productStockToolName {
			var stock struct {
				Code        string `json:"product_code"`
				ProductName string `json:"product_name"`
				Status      string `json:"status"`
				SKU         string `json:"sku_id"`
				Spec        string `json:"specification"`
				Reference   string `json:"reference_id"`
				Quantity    *int   `json:"quantity"`
				OnSale      *int   `json:"is_onsale"`
				CheckedAt   *int64 `json:"checked_at"`
				Options     []struct {
					SKU  string `json:"sku_id"`
					Spec string `json:"specification"`
				} `json:"options"`
				Error string `json:"error"`
			}
			if decodeProductJSON([]byte(result.Content), &stock) != nil || stock.Code != args.Code || len(stock.Options) > 100 {
				return false
			}
			switch stock.Status {
			case "ok":
				if !productIdentifier(stock.SKU) || strings.TrimSpace(stock.Spec) == "" || !productIdentifier(stock.Reference) ||
					stock.Quantity == nil || *stock.Quantity < 0 || stock.OnSale == nil || (*stock.OnSale != 0 && *stock.OnSale != 1) ||
					stock.CheckedAt == nil || *stock.CheckedAt > time.Now().UnixMilli() || time.Now().UnixMilli()-*stock.CheckedAt > 60_000 ||
					(args.SKU != "" && args.SKU != stock.SKU) || (args.Specification != "" && args.Specification != stock.Spec) {
					return false
				}
				p.references[stock.Reference] = true
			case "select_sku", "clarify":
				if p.request.Stage == "finish" || stock.Status != "select_sku" || p.request.Stage != "continue" {
					return false
				}
				if len(stock.Options) == 0 {
					return false
				}
				for _, option := range stock.Options {
					if !productIdentifier(option.SKU) || strings.TrimSpace(option.Spec) == "" {
						return false
					}
				}
				seenOptions := make(map[string]bool, len(stock.Options))
				for _, option := range stock.Options {
					if seenOptions[option.SKU] {
						return false
					}
					seenOptions[option.SKU] = true
				}
				p.requiredOutcome = "clarify"
			case "unavailable":
				if p.request.Stage == "continue" {
					return false
				}
				p.requiredOutcome = "manual"
			default:
				return false
			}
			continue
		}
		detail, reference, valid := readProductDetailResult(result.Content, args.Code)
		if !valid || args.Code != detail.Code ||
			(detail.SKU != "" && !productIdentifier(detail.SKU)) || len(detail.Evidence) > 20 {
			return false
		}
		switch detail.Status {
		case "found":
			if len(detail.Evidence) == 0 && reference == "" {
				return false
			}
		case "clarify":
			p.requiredOutcome = "clarify"
		case "expired", "missing":
			if p.requiredOutcome != "clarify" {
				p.requiredOutcome = "manual"
			}
		default:
			return false
		}
		if reference != "" {
			p.references[reference] = true
		}
		for _, evidence := range detail.Evidence {
			if !productIdentifier(evidence.ID) || strings.TrimSpace(evidence.Answer) == "" ||
				(evidence.Field != "fact" && evidence.Field != "price") {
				return false
			}
			p.references[evidence.ID] = true
		}
	}
	return true
}

func productFAQReferences(messages []chatMessage) map[string]bool {
	refs := make(map[string]bool)
	const prefix = "本店商品候选及通用已审核资料，仅供参考。\n"
	for _, message := range messages {
		if value, ok := message.Content.(string); message.Role == "user" && ok && strings.HasPrefix(value, prefix) {
			var data struct{ Knowledge []struct{ ID string } }
			if json.Unmarshal([]byte(strings.TrimPrefix(value, prefix)), &data) == nil {
				for _, item := range data.Knowledge {
					if productIdentifier(item.ID) {
						refs[item.ID] = true
					}
				}
			}
		}
	}
	return refs
}

func (h *Host) prepareProductReply(c *gin.Context) {
	req, err := parseProductRequest(c.Request.Body)
	if err != nil {
		clientFailure(c, 400, "invalid_request")
		return
	}
	identity := identityOf(c)
	p := &productRound{request: req, digest: productHash(req), references: productFAQReferences(req.Messages)}
	err = model.DB.Where("user_id = ? AND request_id = ?", identity.UserID, req.ID).First(&p.row).Error
	if err == nil {
		if p.row.SessionID != identity.SID {
			clientFailure(c, 409, "request_conflict")
			return
		}
		if req.Stage == "cancel" {
			status := p.row.State
			if p.row.State == "awaiting" {
				if closeProductReply(model.DB, p.row, "awaiting", "failed") != nil {
					clientFailure(c, 409, "request_conflict")
					return
				}
				status = "cancelled"
			}
			c.AbortWithStatusJSON(200, gin.H{"status": status})
			return
		}
		digest := p.row.StartDigest
		if req.Stage == "continue" {
			digest = p.row.ContinueDigest
		} else if req.Stage == "finish" {
			digest = p.row.FinishDigest
		}
		if digest != "" && digest != p.digest ||
			(req.Stage == "continue" || req.Stage == "finish") && p.row.BaseDigest != productHash(req.Messages) {
			clientFailure(c, 409, "request_conflict")
			return
		}
		if raw, err := readProductResult(identity.UserID, p.requestID()); err == nil {
			if h.deliveryAllowed(c, strings.TrimPrefix(c.GetHeader("Authorization"), "Bearer ")) {
				c.Data(200, "application/json", raw)
				c.Abort()
			}
			return
		}
		if (req.Stage != "continue" && req.Stage != "finish") || p.row.State != "awaiting" || p.row.AwaitUntil <= time.Now().Unix() {
			switch p.row.State {
			case "starting", "finishing":
				clientFailure(c, 409, "request_pending")
			case "uncertain":
				clientFailure(c, 503, "request_uncertain")
			default:
				clientFailure(c, 409, "request_conflict")
			}
			return
		}
		if !p.validateResults() {
			clientFailure(c, 400, "invalid_request")
			return
		}
	} else if !errors.Is(err, gorm.ErrRecordNotFound) {
		clientFailure(c, 503, "temporarily_unavailable")
		return
	} else if req.Stage != "start" {
		clientFailure(c, 409, "request_conflict")
		return
	}
	c.Set("lingtu_product_round", p)
	h.prepareChat(c)
}

func (p *productRound) reserve(uid int, sid string, admission string, limits lingtu.TrialLimits) (lingtu.Reservation, error) {
	var reservation lingtu.Reservation
	err := model.DB.Transaction(func(tx *gorm.DB) error {
		store, now := lingtu.NewTrialStore(tx), time.Now()
		if p.request.Stage == "start" {
			var err error
			reservation, err = store.ReserveWithLimits(uid, p.request.ID, p.digest, now, limits)
			if err != nil || !reservation.Created {
				return err
			}
			p.row = managedProductReply{UserID: uid, RequestID: p.request.ID, SessionID: sid, State: "starting",
				StartDigest: p.digest, BaseDigest: productHash(p.request.Messages), Admission: admission}
			return tx.Create(&p.row).Error
		}
		if p.row.Admission != admission {
			return lingtu.ErrRequestConflict
		}
		// The limit gate is acquired before the row transition to keep lock ordering consistent.
		if err := store.ReserveProductRound(uid, p.requestID(), now, limits); err != nil {
			return err
		}
		nextState, digestColumn := "finishing", "finish_digest"
		if p.request.Stage == "continue" {
			nextState, digestColumn = "continuing", "continue_digest"
		}
		result := tx.Model(&managedProductReply{}).Where("user_id = ? AND request_id = ? AND state = ? AND await_until > ?", uid, p.request.ID, "awaiting", now.Unix()).
			Updates(map[string]any{"state": nextState, digestColumn: p.digest, "active_stage": p.request.Stage})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return lingtu.ErrRequestConflict
		}
		reservation = lingtu.Reservation{Created: true, State: "pending"}
		p.row.State, p.row.ActiveStage = nextState, p.request.Stage
		return nil
	})
	return reservation, err
}

func (p *productRound) settle(tx *gorm.DB, outcome string, hasTools bool) error {
	store := lingtu.NewTrialStore(tx)
	next := outcome
	if hasTools {
		next = "awaiting"
		if err := store.KeepProductToolRound(p.row.UserID, p.requestID()); err != nil {
			return err
		}
	} else {
		if p.request.Stage != "start" {
			if err := store.SettleProductRound(p.row.UserID, p.requestID(), outcome); err != nil {
				return err
			}
		}
		if err := store.Settle(p.row.UserID, p.request.ID, outcome); err != nil {
			return err
		}
	}
	err := changeProductState(tx, p.row, p.row.State, next, time.Now().Add(productWait).Unix())
	if err == nil && next == "awaiting" {
		return tx.Model(&managedProductReply{}).Where("user_id = ? AND request_id = ? AND state = ?", p.row.UserID, p.row.RequestID, next).
			Update("active_stage", "").Error
	}
	return err
}

func changeProductState(tx *gorm.DB, row managedProductReply, from, to string, deadline int64) error {
	result := tx.Model(&managedProductReply{}).Where("user_id = ? AND request_id = ? AND state = ?", row.UserID, row.RequestID, from).
		Updates(map[string]any{"state": to, "await_until": deadline, "active_stage": ""})
	if result.Error == nil && result.RowsAffected != 1 {
		return lingtu.ErrSettlementConflict
	}
	return result.Error
}

func closeProductReply(db *gorm.DB, row managedProductReply, from, to string) error {
	return db.Transaction(func(tx *gorm.DB) error {
		store := lingtu.NewTrialStore(tx)
		if from == "continuing" || from == "finishing" {
			stageID := productFinishPrefix + row.RequestID
			if row.ActiveStage == "continue" {
				stageID = productContinuePrefix + row.RequestID
			}
			if err := store.SettleProductRound(row.UserID, stageID, to); err != nil {
				return err
			}
		}
		if err := store.Settle(row.UserID, row.RequestID, to); err != nil {
			return err
		}
		return changeProductState(tx, row, from, to, 0)
	})
}

func recoverProductReplies(db *gorm.DB, startup bool) error {
	var rows []managedProductReply
	query := db.Where("state = ? AND await_until <= ?", "awaiting", time.Now().Unix())
	if startup {
		query = query.Or("state IN ?", []string{"starting", "continuing", "finishing"})
	}
	if err := query.Find(&rows).Error; err != nil {
		return err
	}
	for _, row := range rows {
		outcome := "uncertain"
		if row.State == "awaiting" {
			outcome = "failed"
		}
		if err := closeProductReply(db, row, row.State, outcome); err != nil && !errors.Is(err, lingtu.ErrSettlementConflict) {
			return err
		}
	}
	return nil
}

func writeProductResult(tx *gorm.DB, p *productRound, plain []byte) error {
	vault, err := lingtu.RuntimeVault()
	if err != nil {
		return err
	}
	id := p.requestID()
	sealed, err := vault.Seal(resultContext(p.row.UserID, id), plain)
	if err != nil {
		return err
	}
	if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&managedResult{
		UserID: p.row.UserID, RequestID: id, Digest: p.digest, Payload: resultCiphertext(sealed), ExpiresAt: time.Now().Add(productReplayWindow).Unix(),
	}).Error; err != nil {
		return err
	}
	if p.request.Stage == "continue" {
		var response struct{ Choices []productChoice }
		if json.Unmarshal(plain, &response) == nil && len(response.Choices) == 1 && response.Choices[0].Finish == "tool_calls" {
			return writeProductHistory(tx, p)
		}
	}
	return nil
}

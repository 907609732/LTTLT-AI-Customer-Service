package lingtuhost

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/controller"
	"github.com/QuantumNous/new-api/lingtu"

	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/tokenkit"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"gorm.io/gorm/schema"
)

const internalTokenName = "lingtu-managed-internal"
const internalModelLimits = "deepseek-flash,qwen-plus,qwen3-vl-plus"

// 16384 is the managed text context ceiling before reservation. Base64 image
// data is never counted as text; images keep their separate bounded checks.
const managedChatTextLimit = 16384

var internalTokenMu sync.Mutex
var chatCleanupMu sync.Mutex
var chatCleanupHosts []*Host

// Shutdown stops registered managed-host background jobs.
func Shutdown() {
	chatCleanupMu.Lock()
	defer chatCleanupMu.Unlock()
	for _, h := range chatCleanupHosts {
		h.Shutdown()
	}
	chatCleanupHosts = nil
}

// relayBuffer never exposes provider headers or bytes to the real writer.
type relayBuffer struct {
	gin.ResponseWriter
	body              bytes.Buffer
	headers           http.Header
	code, size, limit int
	tooLarge          bool
}

func newRelayBuffer(w gin.ResponseWriter, limit int) *relayBuffer {
	return &relayBuffer{ResponseWriter: w, headers: make(http.Header), code: 200, size: -1, limit: limit}
}
func (b *relayBuffer) Header() http.Header { return b.headers }
func (b *relayBuffer) WriteHeader(code int) {
	if b.size < 0 {
		b.code = code
	}
}
func (b *relayBuffer) WriteHeaderNow() {
	if b.size < 0 {
		b.size = 0
	}
}
func (b *relayBuffer) Write(data []byte) (int, error) {
	b.WriteHeaderNow()
	if len(data) > b.limit-b.body.Len() {
		b.tooLarge = true
		return len(data), nil
	}
	b.size += len(data)
	return b.body.Write(data)
}
func (b *relayBuffer) WriteString(s string) (int, error) { return b.Write([]byte(s)) }
func (b *relayBuffer) Status() int                       { return b.code }
func (b *relayBuffer) Size() int                         { return b.size }
func (b *relayBuffer) Written() bool                     { return b.size >= 0 }
func (b *relayBuffer) Flush()                            { b.WriteHeaderNow() }
func (b *relayBuffer) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	return nil, nil, errors.New("managed relay does not support hijacking")
}
func (b *relayBuffer) Pusher() http.Pusher      { return nil }
func (b *relayBuffer) CloseNotify() <-chan bool { return make(chan bool) }

type managedUsage struct {
	CostCacheReadCNY string `json:"cost_cache_read_cny" gorm:"type:varchar(32)"`
	CacheReadTokens  int    `json:"cache_read_tokens"`
	CacheUsageKnown  bool   `json:"cache_usage_known" gorm:"not null;default:false"`
	CostMicros       int64  `json:"cost_micros" gorm:"not null;default:0"`
	CostKnown        bool   `json:"cost_known" gorm:"not null;default:false"`
	CostStatus       string `json:"cost_status" gorm:"type:varchar(32)"`

	CostSnapshot  bool   `gorm:"not null;default:false"`
	CostInputCNY  string `gorm:"type:varchar(32)"`
	CostOutputCNY string `gorm:"type:varchar(32)"`

	UserID          int    `gorm:"primaryKey;autoIncrement:false"`
	RequestID       string `gorm:"type:varchar(128);primaryKey"`
	Purpose         string `gorm:"type:varchar(16)"`
	ParentRequestID string `json:"parent_request_id,omitempty" gorm:"type:varchar(128);index"`
	Model           string `gorm:"type:varchar(128)"`
	ChannelID       int    `gorm:"not null;default:0;index"`
	ChannelName     string `gorm:"type:varchar(128)"`
	UpstreamModel   string `json:"upstream_model" gorm:"type:varchar(128)"`
	InputTokens     int
	OutputTokens    int
	UsageKnown      bool   `gorm:"not null;default:false"`
	Diagnostic      string `gorm:"type:varchar(64)"`
	CreatedAt       int64  `gorm:"autoCreateTime:false;index"`
}

func (managedUsage) TableName() string { return "lingtu_usage" }

// MySQL TEXT is limited to 64KiB; bounded encrypted responses need LONGTEXT.
type resultCiphertext string

func (resultCiphertext) GormDataType() string { return "string" }
func (resultCiphertext) GormDBDataType(db *gorm.DB, _ *schema.Field) string {
	if db.Dialector.Name() == "mysql" {
		return "LONGTEXT"
	}
	return "TEXT"
}

type managedResult struct {
	UserID    int              `gorm:"primaryKey;autoIncrement:false"`
	RequestID string           `gorm:"type:varchar(128);primaryKey"`
	Digest    string           `gorm:"type:varchar(128);not null"`
	Payload   resultCiphertext `gorm:"not null"`
	ExpiresAt int64            `gorm:"not null;index"`
}

func (managedResult) TableName() string        { return "lingtu_results" }
func resultContext(uid int, rid string) string { return fmt.Sprintf("result/%d/%s", uid, rid) }
func (h *Host) migrateChat() error {
	if err := model.DB.AutoMigrate(&managedUsage{}, &managedResult{}, &managedProductReply{}); err != nil {
		return err
	}
	if err := h.trials.Migrate(); err != nil {
		return err
	}
	if err := recoverProductReplies(model.DB, true); err != nil {
		return err
	}
	if err := h.trials.RecoverPending(); err != nil {
		return err
	}
	return model.DB.Where("expires_at <= ?", time.Now().Unix()).Delete(&managedResult{}).Error
}

// Shutdown stops background result expiry cleanup when the server shuts down.
func (h *Host) Shutdown() {
	if h.cleanupStop != nil {
		h.cleanupOnce.Do(func() { close(h.cleanupStop) })
	}
}
func (h *Host) startChatCleanup() {
	h.cleanupStop = make(chan struct{})
	chatCleanupMu.Lock()
	chatCleanupHosts = append(chatCleanupHosts, h)
	chatCleanupMu.Unlock()
	go func() {
		ticker := time.NewTicker(time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				_ = recoverProductReplies(model.DB, false)
				_ = model.DB.Where("expires_at <= ?", time.Now().Unix()).Delete(&managedResult{}).Error
			case <-h.cleanupStop:
				return
			}
		}
	}()
}

type chatMessage struct {
	Role    string `json:"role"`
	Content any    `json:"content"`
}
type chatInput struct {
	RequestID string `json:"client_request_id"`
	Model     string `json:"model,omitempty"`
	// Purpose and PolicyVersion are optional for backward compatibility. Old
	// calls omitting both keep their historical digest and reply behavior.
	Purpose        string        `json:"purpose,omitempty"`
	PolicyVersion  *int          `json:"policy_version,omitempty"`
	LearningSource string        `json:"learning_source,omitempty"`
	Messages       []chatMessage `json:"messages"`
}

func parseChat(r io.Reader) (chatInput, string, error) {
	var in chatInput
	raw, err := io.ReadAll(io.LimitReader(r, 16*1024*1024+1))
	if err != nil || len(raw) > 16*1024*1024 {
		return in, "", errors.New("invalid request")
	}
	if json.Unmarshal(raw, &in) != nil || len(in.RequestID) < 1 || len(in.RequestID) > 128 || (strings.HasPrefix(in.RequestID, "summary_") || strings.HasPrefix(in.RequestID, productFinishPrefix)) || len(in.Messages) < 1 || len(in.Messages) > 64 {
		return in, "", errors.New("invalid request")
	}
	if in.Model != "" && !modelIdentifier(in.Model) {
		return in, "", errors.New("invalid model")
	}
	// Optional policy fields are decoded separately so JSON null, strings,
	// floats and other non-integer types cannot silently become zero values.
	var optional struct {
		Purpose        json.RawMessage `json:"purpose"`
		PolicyVersion  json.RawMessage `json:"policy_version"`
		LearningSource json.RawMessage `json:"learning_source"`
	}
	if json.Unmarshal(raw, &optional) != nil {
		return in, "", errors.New("invalid request")
	}
	if len(optional.Purpose) > 0 {
		value := bytes.TrimSpace(optional.Purpose)
		var purpose string
		if len(value) == 0 || value[0] != '"' || json.Unmarshal(value, &purpose) != nil || (purpose != "reply" && purpose != "learning") {
			return in, "", errors.New("invalid purpose")
		}
		in.Purpose = purpose
	}
	if len(optional.PolicyVersion) > 0 {
		value := bytes.TrimSpace(optional.PolicyVersion)
		var version int
		// A JSON number must start with a digit here; this rejects null, quoted
		// strings and negative values before the integer decode.
		if len(value) == 0 || value[0] < '0' || value[0] > '9' || json.Unmarshal(value, &version) != nil || version < 0 {
			return in, "", errors.New("invalid policy version")
		}
		in.PolicyVersion = &version
	}
	if len(optional.LearningSource) > 0 {
		value := bytes.TrimSpace(optional.LearningSource)
		var source string
		if len(value) == 0 || value[0] != '"' || json.Unmarshal(value, &source) != nil || (source != "pdd_detail_text" && source != "pdd_detail_image") {
			return in, "", errors.New("invalid learning source")
		}
		in.LearningSource = source
	}
	if in.LearningSource != "" && in.Purpose != "learning" {
		return in, "", errors.New("learning source requires learning purpose")
	}
	if in.Purpose == "learning" && in.LearningSource == "" {
		return in, "", errors.New("learning requires a typed source")
	}
	images := 0
	textBytes := len(raw)
	for _, m := range in.Messages {
		if (m.Role != "system" && m.Role != "user" && m.Role != "assistant") || !validChatContent(m.Role, m.Content, &images) {
			return in, "", errors.New("invalid message")
		}
		if parts, ok := m.Content.([]any); ok {
			for _, part := range parts {
				p, ok := part.(map[string]any)
				if !ok || p["type"] != "image_url" {
					continue
				}
				if image, ok := p["image_url"].(map[string]any); ok {
					if url, ok := image["url"].(string); ok && strings.HasPrefix(url, "data:image/png;base64,") {
						textBytes -= len(url)
					}
				}
			}
		}
	}
	if textBytes > 128*1024 {
		return in, "", errors.New("invalid request")
	}
	return in, chatDigest(in), nil
}

// Estimated text input uses the existing tokenkit weights for the admitted
// upstream model. Only text parts count: base64 image data is excluded.
func countManagedTextTokens(upstreamModel string, messages []chatMessage) int {
	total := 0
	for _, message := range messages {
		switch content := message.Content.(type) {
		case string:
			total += tokenkit.Estimate(upstreamModel, content)
		case []any:
			for _, value := range content {
				part, ok := value.(map[string]any)
				if !ok || part["type"] != "text" {
					continue
				}
				if text, ok := part["text"].(string); ok {
					total += tokenkit.Estimate(upstreamModel, text)
				}
			}
		}
	}
	return total
}

func selectedChannel(selected string) (model.Channel, error) {
	channel, _, err := selectedChannelSnapshot(selected)
	return channel, err
}
func selectedChannelSnapshot(selected string) (model.Channel, lingtu.ModelConnection, error) {
	var binding lingtu.ModelConnection
	err := model.DB.First(&binding, "model_id = ?", selected).Error
	if err == nil {
		var channel model.Channel
		if err := model.DB.First(&channel, binding.ChannelID).Error; err != nil {
			return channel, binding, err
		}
		provider, ok := managedProvider(binding.Provider)
		if !ok || !binding.Enabled || channel.Status != common.ChannelStatusEnabled || binding.ConfigHash != channelHash(channel) || !credentialConfigured(provider, channel) {
			return channel, binding, errors.New("model not ready")
		}
		if err := validateModelURL(provider, channel.GetBaseURL(), true); err != nil {
			return channel, binding, err
		}
		return channel, binding, nil
	}
	if !errors.Is(err, gorm.ErrRecordNotFound) {
		return model.Channel{}, binding, err
	}
	name := ""
	switch selected {
	case "deepseek-flash":
		name = "lingtu-deepseek"
	case "qwen-plus":
		name = "lingtu-qwen"
	case visionModel:
		name = "lingtu-qwen-vision"
	default:
		return model.Channel{}, binding, errors.New("unknown model")
	}
	var channel model.Channel
	if err := model.DB.Where("name = ? AND type = ? AND status = ?", name, 1, common.ChannelStatusEnabled).First(&channel).Error; err != nil {
		return channel, binding, err
	}
	if strings.TrimSpace(channel.Key) == "" {
		return channel, binding, errors.New("missing key")
	}
	for _, m := range strings.Split(channel.Models, ",") {
		if strings.TrimSpace(m) == selected {
			return channel, binding, nil
		}
	}
	return channel, binding, errors.New("model missing")
}

// The persistent internal token remains restricted to its legacy allowlist.
// Only a prepared managed request narrows the per-request native limit to the
// exact upstream model of its already pinned channel. No client field controls it.
func (h *Host) restrictManagedModelLimit(c *gin.Context) {
	upstream := c.GetString("lingtu_upstream_model")
	if !c.GetBool("lingtu_internal") || c.GetInt("lingtu_channel") <= 0 || !modelIdentifier(upstream) {
		clientFailure(c, 403, "model_not_ready")
		return
	}
	c.Set("token_model_limit_enabled", true)
	c.Set("token_model_limit", map[string]bool{upstream: true})
	c.Next()
}
func resolveInternalToken() (model.Token, error) {
	internalTokenMu.Lock()
	defer internalTokenMu.Unlock()
	var root model.User
	if err := model.DB.Where("role = ? AND status = ?", common.RoleRootUser, common.UserStatusEnabled).First(&root).Error; err != nil {
		return model.Token{}, err
	}
	var token model.Token
	err := model.DB.Where("name = ?", internalTokenName).First(&token).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		key, keyErr := common.GenerateKey()
		if keyErr != nil {
			return token, keyErr
		}
		token = model.Token{UserId: root.Id, Key: key, Name: internalTokenName, Status: common.TokenStatusEnabled, UnlimitedQuota: true, ModelLimitsEnabled: true, ModelLimits: internalModelLimits, ExpiredTime: -1, CreatedTime: time.Now().Unix(), Group: "default"}
		err = model.DB.Create(&token).Error
	}
	if err != nil {
		return token, err
	}
	if token.UserId != root.Id || token.Status != common.TokenStatusEnabled || !token.UnlimitedQuota || !token.ModelLimitsEnabled || (token.ModelLimits != "deepseek-flash,qwen-plus" && token.ModelLimits != internalModelLimits) || token.ExpiredTime != -1 || token.Key == "" {
		return token, errors.New("invalid internal token")
	}

	if token.ModelLimits != internalModelLimits {
		result := model.DB.Model(&model.Token{}).Where("id = ? AND model_limits = ?", token.Id, token.ModelLimits).Update("model_limits", internalModelLimits)
		if result.Error != nil {
			return token, result.Error
		}
		if result.RowsAffected != 1 {
			return token, errors.New("internal token changed")
		}
		token.ModelLimits = internalModelLimits
	}
	return token, nil
}
func (h *Host) injectInternalToken(c *gin.Context) {
	token, err := resolveInternalToken()
	if err != nil {
		clientFailure(c, 503, "model_not_ready")
		return
	}
	c.Set("lingtu_internal_key", token.Key)
	c.Request.Header.Set("Authorization", "Bearer sk-"+token.Key+"-"+strconv.Itoa(c.GetInt("lingtu_channel")))
	c.Next()
}
func (h *Host) nativeChat(c *gin.Context) {
	setting, _ := common.GetContextKeyType[dto.UserSetting](c, constant.ContextKeyUserSetting)
	setting.AcceptUnsetRatioModel = true
	common.SetContextKey(c, constant.ContextKeyUserSetting, setting)
	controller.Relay(c, types.RelayFormatOpenAI)
}
func (h *Host) deliveryAllowed(c *gin.Context, jwt string) bool {
	if _, err := h.sessions.Authenticate(jwt, time.Now()); err != nil {
		clientFailure(c, 401, "session_expired")
		return false
	}
	var account lingtu.ManagedAccount
	if model.DB.First(&account, "user_id = ?", identityOf(c).UserID).Error != nil || account.Status != "enabled" {
		clientFailure(c, 403, "account_disabled")
		return false
	}
	return true
}
func (h *Host) serveExisting(c *gin.Context, in chatInput, digest, jwt string) bool {
	uid := identityOf(c).UserID
	var request lingtu.TrialRequest
	err := model.DB.Where("user_id = ? AND request_id = ?", uid, in.RequestID).First(&request).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return false
	}
	if err != nil {
		clientFailure(c, 503, "temporarily_unavailable")
		return true
	}
	if request.Digest != digest {
		clientFailure(c, 409, "request_conflict")
		return true
	}
	switch request.State {
	case "pending", "uncertain":
		clientFailure(c, 409, "request_"+request.State)
	case "success":
		var result managedResult
		if model.DB.Where("user_id = ? AND request_id = ? AND expires_at > ?", uid, in.RequestID, time.Now().Unix()).First(&result).Error != nil || result.Digest != digest {
			clientFailure(c, 410, "result_expired")
			return true
		}
		vault, err := lingtu.RuntimeVault()
		if err != nil {
			clientFailure(c, 503, "temporarily_unavailable")
			return true
		}
		plain, err := vault.Open(resultContext(uid, in.RequestID), string(result.Payload))
		if err != nil {
			clientFailure(c, 410, "result_expired")
			return true
		}
		if h.deliveryAllowed(c, jwt) {
			c.Data(200, "application/json", plain)
			c.Abort()
		}
	default:
		clientFailure(c, 410, "request_failed")
	}
	return true
}
func trialFailure(c *gin.Context, err error) {
	switch {
	case errors.Is(err, lingtu.ErrRequestConflict):
		clientFailure(c, 409, "request_conflict")
	case errors.Is(err, lingtu.ErrTrialRateLimit):
		clientFailure(c, 429, "rate_limited")
	case errors.Is(err, lingtu.ErrAccountConcurrency) || errors.Is(err, lingtu.ErrGlobalConcurrency):
		clientFailure(c, 429, "service_busy")
	case errors.Is(err, lingtu.ErrDailyCallLimit):
		clientFailure(c, 403, "daily_limit")
	case errors.Is(err, lingtu.ErrTrialUnavailable):
		var grant lingtu.TrialGrant
		code := "trial_exhausted"
		if model.DB.First(&grant, "user_id = ?", identityOf(c).UserID).Error == nil && grant.ExpiresAt <= time.Now().Unix() {
			code = "trial_expired"
		}
		clientFailure(c, 403, code)
	default:
		clientFailure(c, 503, "temporarily_unavailable")
	}
}
func (h *Host) prepareChat(c *gin.Context) {
	var in chatInput
	var digest string
	var err error
	var product *productRound
	if value, ok := c.Get("lingtu_product_round"); ok {
		product, _ = value.(*productRound)
	}
	if product != nil {
		in = chatInput{RequestID: product.requestID(), Messages: product.request.Messages}
		digest = product.digest
	} else {
		in, digest, err = parseChat(c.Request.Body)
	}
	auxiliary := false
	if prepared, ok := c.Get("lingtu_summary_input"); ok {
		if summary, valid := prepared.(chatInput); valid {
			in, digest, err, auxiliary = summary, chatDigest(summary), nil, true
		}
	}
	if err != nil {
		clientFailure(c, 400, "invalid_request")
		return
	}
	jwt := strings.TrimPrefix(c.GetHeader("Authorization"), "Bearer ")
	if product == nil && h.serveExisting(c, in, digest, jwt) {
		return
	}
	if product != nil && product.request.Stage == "finish" {
		// Releasing is safe only if admission never advanced the durable continuation.
		defer func() {
			if product.row.State == "awaiting" && c.Writer.Status() >= 400 {
				_ = closeProductReply(model.DB, product.row, "awaiting", "failed")
			}
		}()
	}
	policy, err := lingtu.LoadTrialPolicy(model.DB)
	if err != nil {
		clientFailure(c, 503, "configuration_unavailable")
		return
	}
	// A single context-policy snapshot governs this request. A missing row
	// returns disabled defaults, while a present but unreadable row cannot be
	// treated as disabled: doing so would bypass an administrator's reply rule.
	contextPolicy, contextErr := lingtu.LoadContextPolicy(model.DB)
	policyAware := in.Purpose != "" || in.PolicyVersion != nil || in.LearningSource != ""
	if contextErr != nil {
		clientFailure(c, 503, "configuration_unavailable")
		return
	}
	if in.Purpose == "learning" && in.PolicyVersion == nil {
		clientFailure(c, 400, "policy_version_required")
		return
	}
	// A stale or future version is a conflict before any reservation. A stored
	// success is replayed above by its original digest even after policy change.
	if in.PolicyVersion != nil && *in.PolicyVersion != contextPolicy.Revision {
		clientFailure(c, 409, "policy_version_stale")
		return
	}
	var account lingtu.ManagedAccount
	uid := identityOf(c).UserID
	if model.DB.First(&account, "user_id = ?", uid).Error != nil || account.Status != "enabled" {
		clientFailure(c, 403, "account_disabled")
		return
	}
	selection, err := resolveModelPolicy(model.DB, policy, account.Model)
	if err != nil {
		clientFailure(c, 503, "model_not_ready")
		return
	}
	selected := selection.DefaultModel
	if in.Model != "" {
		if !selection.allows(in.Model) {
			clientFailure(c, 403, "model_not_allowed")
			return
		}
		selected = in.Model
	}
	images := containsImages(in.Messages)
	// The desktop never picks a model. Keep text on the policy default (DeepSeek
	// for the shipped defaults) and route image-bearing requests to a visual
	// model inside the allowed scope. An explicit client model is still honoured
	// as asked and is never silently replaced.
	if images && in.Model == "" {
		routed, ok := imageModel(selection)
		if !ok {
			clientFailure(c, 400, "vision_unavailable")
			return
		}
		selected = routed
	}
	channel, binding, err := selectedChannelSnapshot(selected)
	if err != nil {
		clientFailure(c, 503, "model_not_ready")
		return
	}
	if product != nil && !productChannel(channel) {
		clientFailure(c, 503, "model_not_ready")
		return
	}
	if images && channel.Models != visionModel {
		clientFailure(c, 400, "vision_unavailable")
		return
	}
	// The policy decides the purpose, output budget and whether the hidden
	// reply prompt is present. The client cannot raise either budget.
	hiddenPrompt := ""
	maxTokens := policy.MaxTokens
	purpose := "reply"
	if in.Purpose == "learning" {
		purpose = "learning"
		if !contextPolicy.Learning.Enabled {
			clientFailure(c, 403, "learning_disabled")
			return
		}
		if !slices.Contains(contextPolicy.Learning.AllowedSources, in.LearningSource) {
			clientFailure(c, 403, "learning_source_not_allowed")
			return
		}
		// A text-only source cannot smuggle image parts through an allowed text
		// label, and an image source must actually carry image evidence.
		if images != (in.LearningSource == "pdd_detail_image") {
			clientFailure(c, 400, "learning_source_mismatch")
			return
		}
		if images && !contextPolicy.Learning.VisionEnabled {
			clientFailure(c, 403, "vision_disabled")
			return
		}
		maxTokens = contextPolicy.Learning.MaxOutputTokens
	} else if !auxiliary && contextPolicy.RuntimeContext.Enabled {
		hiddenPrompt = contextPolicy.RuntimeContext.SystemPrompt
	}
	if auxiliary {
		purpose = "summary"
	}
	// The hidden server rule is a system message prepended to the upstream
	// request only. Client-supplied system messages follow it as untrusted input.
	upstreamMessages := in.Messages
	if hiddenPrompt != "" {
		upstreamMessages = make([]chatMessage, 0, len(in.Messages)+1)
		upstreamMessages = append(upstreamMessages, chatMessage{Role: "system", Content: hiddenPrompt})
		upstreamMessages = append(upstreamMessages, in.Messages...)
	}
	// Count text only, using the actual admitted upstream model. Base64 image
	// payloads never enter tokenkit; the existing PNG/image bounds still apply.
	// Legacy calls keep their previous cap when the new rule is disabled. Once
	// enabled, the hidden prompt and every caller's text share the 16384 ceiling.
	inputTokens := countManagedTextTokens(channel.Models, upstreamMessages)
	if product != nil {
		inputTokens = product.countTokens(channel.Models, upstreamMessages)
	}
	if (product != nil || policyAware || hiddenPrompt != "") && inputTokens > managedChatTextLimit {
		clientFailure(c, 400, "context_too_large")
		return
	}
	// The same admitted config supplies native dispatch, usage and sanitization,
	// even if an administrator changes the channel before TokenAuth/Distribute.
	if err = service.BindLingtuAdmittedChannel(c, &channel); err != nil {
		clientFailure(c, 503, "model_not_ready")
		return
	}
	limits := lingtu.TrialLimits{PerAccountConcurrent: policy.PerAccountConcurrent, RequestsPerMinute: policy.RequestsPerMinute, GlobalConcurrent: policy.GlobalConcurrent, DailyCalls: policy.DailyCalls}
	var reservation lingtu.Reservation
	if product != nil {
		admission := productHash([]any{selected, channel.Id, channelHash(channel), contextPolicy.Revision, policy})
		reservation, err = product.reserve(uid, identityOf(c).SID, admission, limits)
	} else {
		reservation, err = h.trials.ReserveWithLimits(uid, in.RequestID, digest, time.Now(), limits)
	}
	if err != nil {
		if product != nil && product.request.Stage == "finish" && !errors.Is(err, lingtu.ErrAccountConcurrency) && !errors.Is(err, lingtu.ErrGlobalConcurrency) && !errors.Is(err, lingtu.ErrTrialRateLimit) && !errors.Is(err, lingtu.ErrDailyCallLimit) && !errors.Is(err, lingtu.ErrRequestConflict) {
			// A concurrent stage may already have acquired its slot. Its result is never replayed as a new call.
			clientFailure(c, 409, "request_pending")
			return
		}
		trialFailure(c, err)
		return
	}
	if !reservation.Created {
		if product != nil {
			clientFailure(c, 409, "request_pending")
			return
		}
		if !h.serveExisting(c, in, digest, jwt) {
			clientFailure(c, 503, "temporarily_unavailable")
		}
		return
	}
	if auxiliary {
		if err = h.trials.MarkAuxiliary(uid, in.RequestID); err != nil {
			_ = h.trials.Settle(uid, in.RequestID, "failed")
			clientFailure(c, 503, "temporarily_unavailable")
			return
		}
	}
	channelName := channel.Name
	if binding.ChannelID != 0 {
		channelName = binding.Name
	}
	usage := managedUsage{UserID: uid, RequestID: in.RequestID, Purpose: purpose, Model: selected, ChannelID: channel.Id, ChannelName: channelName, UpstreamModel: channel.Models, Diagnostic: "pending", CreatedAt: time.Now().Unix()}

	// Every new request pins even an unpriced admission: later rate edits cannot
	// invent historical prices. Only actual reported tokens are costed.
	usage.CostSnapshot = true
	usage.CostStatus = "pending"
	if binding.CostRateModel == channel.Models {
		usage.CostInputCNY, usage.CostOutputCNY, usage.CostCacheReadCNY = binding.InputCNY, binding.OutputCNY, binding.CacheReadCNY
	}
	if product != nil {
		usage.ParentRequestID = product.request.ID
	}
	if err = model.DB.Create(&usage).Error; err != nil {
		if product != nil {
			_ = closeProductReply(model.DB, product.row, product.row.State, "failed")
		} else {
			_ = h.trials.Settle(uid, in.RequestID, "failed")
		}
		clientFailure(c, 503, "temporarily_unavailable")
		return
	}
	originalWriter := c.Writer
	capture := newRelayBuffer(originalWriter, 2*1024*1024)
	originalHeaders := c.Request.Header
	originalPath, originalQuery, originalURI := c.Request.URL.Path, c.Request.URL.RawQuery, c.Request.RequestURI
	c.Writer = capture
	c.Request.Header = make(http.Header)
	c.Request.Header.Set("Content-Type", "application/json")
	serverRequestID := sha256.Sum256([]byte(fmt.Sprintf("%d/%s", uid, in.RequestID)))
	safeRequestID := hex.EncodeToString(serverRequestID[:])
	c.Request.Header.Set("X-Request-Id", safeRequestID)
	c.Request.URL.Path = "/v1/chat/completions"
	c.Request.URL.RawQuery = ""
	c.Request.RequestURI = "/v1/chat/completions"
	if auxiliary {
		maxTokens = min(maxTokens, c.GetInt("lingtu_summary_budget"))
	}
	wire := gin.H{"model": channel.Models, "messages": upstreamMessages, "stream": false, "max_tokens": maxTokens}
	if product != nil {
		product.upstream(wire, upstreamMessages)
	}
	requestBody, _ := json.Marshal(wire)
	c.Request.Body = io.NopCloser(bytes.NewReader(requestBody))
	c.Request.ContentLength = int64(len(requestBody))
	c.Set("lingtu_internal", true)
	c.Set("lingtu_channel", channel.Id)
	c.Set("lingtu_upstream_model", channel.Models)
	c.Set(common.RequestIdKey, safeRequestID)
	// All exits, including panic, settle conservatively and restore the real writer.
	defer func() {
		panicValue := recover()
		c.Writer = originalWriter
		c.Request.Header = originalHeaders
		c.Request.URL.Path = originalPath
		c.Request.URL.RawQuery = originalQuery
		c.Request.RequestURI = originalURI
		outcome, diagnostic := "failed", "relay_rejected"
		started := c.GetBool("lingtu_upstream_started")
		upstreamStatus := c.GetInt("lingtu_upstream_status")
		if started {
			outcome = "uncertain"
			diagnostic = "upstream_uncertain"
		}
		if started && upstreamStatus >= 400 && upstreamStatus < 500 {
			outcome = "failed"
			diagnostic = "upstream_rejected"
		}
		// Provider token facts survive a rejected reply, capture error or panic.
		// Delivery acceptance must never erase already-reported consumption.
		providerUsage := &managedTokenUsage{}
		if c.GetBool("lingtu_provider_usage_seen") && c.GetBool("lingtu_provider_usage_known") {
			providerUsage = &managedTokenUsage{Input: c.GetInt("lingtu_provider_input_tokens"), Output: c.GetInt("lingtu_provider_output_tokens"), Known: true}
		}
		usage.InputTokens, usage.OutputTokens, usage.UsageKnown = providerUsage.Input, providerUsage.Output, providerUsage.Known
		var plain []byte
		var hasTools bool
		if panicValue == nil && started && upstreamStatus >= 200 && upstreamStatus < 300 && capture.Status() == 200 && !capture.tooLarge {
			outcome, diagnostic = "failed", "invalid_model_reply"
			secrets := append(channel.GetKeys(), c.GetString("lingtu_internal_key"))
			if hiddenPrompt != "" {
				// Reject the full rule and substantial copied excerpts. A prompt
				// remains guidance, never a place to store credentials or secrets.
				secrets = append(secrets, managedPromptEchoChecks(hiddenPrompt)...)
			}
			if product != nil {
				plain, hasTools = product.sanitize(capture.body.Bytes(), selected, providerUsage, secrets)
			} else {
				plain, _, _, _ = sanitizeManagedResponse(capture.body.Bytes(), selected, providerUsage, secrets...)
			}
			if len(plain) > 0 && product == nil && !auxiliary && purpose == "reply" {
				var response struct {
					Choices []struct {
						Message struct {
							Content string `json:"content"`
						} `json:"message"`
					} `json:"choices"`
				}
				if json.Unmarshal(plain, &response) != nil || len(response.Choices) == 0 || !effectiveReply(response.Choices[0].Message.Content) {
					plain = nil
				}
			}
			if len(plain) > 0 {
				outcome = "success"
				diagnostic = "success"
			}
		}
		usage.CacheReadTokens, usage.CacheUsageKnown = c.GetInt("lingtu_provider_cache_read_tokens"), c.GetBool("lingtu_provider_cache_usage_known")
		usage.CostMicros, usage.CostStatus = lingtu.EstimateTokenCost(usage.InputTokens, usage.OutputTokens, usage.CacheReadTokens, usage.UsageKnown, usage.CacheUsageKnown, optionalCostPrice(usage.CostInputCNY), optionalCostPrice(usage.CostOutputCNY), optionalCostPrice(usage.CostCacheReadCNY))
		usage.CostKnown = usage.CostStatus == "estimated"
		usage.Diagnostic = diagnostic
		err := model.DB.Transaction(func(tx *gorm.DB) error {
			if outcome == "success" && product != nil {
				if e := writeProductResult(tx, product, plain); e != nil {
					return e
				}
			}
			if outcome == "success" && product == nil {
				vault, e := lingtu.RuntimeVault()
				if e != nil {
					return e
				}
				sealed, e := vault.Seal(resultContext(uid, in.RequestID), plain)
				if e != nil {
					return e
				}
				if e = tx.Create(&managedResult{UserID: uid, RequestID: in.RequestID, Digest: digest, Payload: resultCiphertext(sealed), ExpiresAt: time.Now().Add(15 * time.Minute).Unix()}).Error; e != nil {
					return e
				}
			}
			if e := tx.Clauses(clause.OnConflict{UpdateAll: true}).Create(&usage).Error; e != nil {
				return e
			}
			if product != nil {
				return product.settle(tx, outcome, hasTools)
			}
			if auxiliary {
				return lingtu.NewTrialStore(tx).SettleAuxiliary(uid, in.RequestID, outcome)
			}
			return lingtu.NewTrialStore(tx).Settle(uid, in.RequestID, outcome)
		})
		if err != nil {
			if product != nil {
				_ = closeProductReply(model.DB, product.row, product.row.State, "uncertain")
			} else {
				_ = h.trials.Settle(uid, in.RequestID, "uncertain")
			}
			clientFailure(c, 503, "request_uncertain")
			return
		}
		if outcome == "success" {
			if h.deliveryAllowed(c, jwt) {
				c.Data(200, "application/json", plain)
				c.Abort()
			}
			return
		}
		if outcome == "uncertain" {
			clientFailure(c, 503, "request_uncertain")
		} else {
			clientFailure(c, 503, "model_unavailable")
		}
	}()
	c.Next()
}

type managedTokenUsage struct {
	Input, Output int
	Known         bool
}

// Keep the existing three-value internal API for callers that do not need provenance.
func sanitizeResponse(raw []byte, selected string, secrets ...string) ([]byte, int, int) {
	clean, input, output, _ := sanitizeManagedResponse(raw, selected, nil, secrets...)
	return clean, input, output
}

// Directly copied prompt text can appear as only a paragraph or sentence in a
// model response. Overlapping 24-rune checks catch substantial verbatim excerpts
// without turning every common short instruction word into a rejection rule.
func managedPromptEchoChecks(prompt string) []string {
	const excerptRunes = 24
	runes := []rune(prompt)
	checks := []string{prompt}
	if len(runes) < excerptRunes {
		return checks
	}
	for start := 0; start+excerptRunes <= len(runes); start += excerptRunes / 2 {
		checks = append(checks, string(runes[start:start+excerptRunes]))
	}
	checks = append(checks, string(runes[len(runes)-excerptRunes:]))
	return checks
}
func sanitizeManagedResponse(raw []byte, selected string, providerUsage *managedTokenUsage, secrets ...string) ([]byte, int, int, bool) {
	var response struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
	}
	if json.Unmarshal(raw, &response) != nil || len(response.Choices) < 1 {
		return nil, 0, 0, false
	}
	content := response.Choices[0].Message.Content
	if strings.TrimSpace(content) == "" {
		return nil, 0, 0, false
	}
	for _, secret := range secrets {
		if secret != "" && strings.Contains(content, secret) {
			return nil, 0, 0, false
		}
	}
	input, output, known := lingtu.ParseTokenUsage(raw)
	if providerUsage != nil {
		input, output, known = providerUsage.Input, providerUsage.Output, providerUsage.Known
	}
	if !known {
		input, output = 0, 0
	}
	payload := gin.H{"model": selected, "choices": []gin.H{{"index": 0, "message": gin.H{"role": "assistant", "content": content}, "finish_reason": "stop"}}}
	if known {
		payload["usage"] = gin.H{"prompt_tokens": input, "completion_tokens": output, "total_tokens": input + output}
	}
	clean, _ := json.Marshal(payload)
	return clean, input, output, known
}

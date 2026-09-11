// AI 助手的本地配置：模型设置（Key 加密落盘）与技能（提示词片段，明文）。
// 与数据源配置共用同一配置目录和同一把 secret.key。
package ai

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"echopendb/internal/datasource"
)

// Settings 已由按供应商独立配置的 AiConfig 取代（v2）

// ProviderInfo 供应商注册信息 + 用户配置（不含明文 Key）
type ProviderInfo struct {
	ID         string   `json:"id"`
	Name       string   `json:"name"`
	BaseURL    string   `json:"baseUrl"`
	Models     []string `json:"models"`        // 内置常用模型
	Thinking   bool     `json:"thinking"`      // 供应商是否支持思考模式开关
	KeyURL     string   `json:"keyUrl"`
	Model      string   `json:"model"`         // 已选模型，未配置为空
	ThinkingOn bool     `json:"thinkingOn"`    // 用户的思考模式开关（仅 Thinking=true 时有意义）
	HasKey     bool     `json:"hasKey"`
	CustomModels []string `json:"customModels"` // 用户自定义模型（内置之外，保存时自动收录）
}

// AiConfig 全部供应商配置与当前使用哪一个
type AiConfig struct {
	Active    string         `json:"active"`
	Providers []ProviderInfo `json:"providers"`
}

// ActiveAI 当前供应商调用 AI 所需的全部信息（含解密 Key，仅后端使用）
type ActiveAI struct {
	Provider Provider
	Model    string
	APIKey   string
	Thinking bool
}

// Skill 一段可复用的提示词，对话时自动注入系统提示
type Skill struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	Content   string    `json:"content"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// Store ai.json / skills.json 的读写，写入原子（临时文件 + rename）
type Store struct {
	dir string
	key []byte
	mu  sync.Mutex
}

// providerState 某供应商已保存的配置（Key 加密落盘）
type providerState struct {
	APIKeyEnc string   `json:"apiKeyEnc"`
	Model     string   `json:"model"`
	Thinking  bool     `json:"thinking"`
	Models    []string `json:"models,omitempty"` // 自定义模型（内置之外的，保存时自动收录）
}

// aiFile ai.json 的落盘形态。v1 只有单一 provider/model/thinking/apiKeyEnc，
// v2 按供应商独立保存；v1 字段仅用于读旧文件迁移（写 v2 时恒为空，omitempty 不写出）
type aiFile struct {
	Version   int                      `json:"version"`
	Provider  string                   `json:"provider"` // 当前使用的供应商
	Providers map[string]providerState `json:"providers"`

	V1Model     string `json:"model,omitempty"`
	V1Thinking  bool   `json:"thinking,omitempty"`
	V1ApiKeyEnc string `json:"apiKeyEnc,omitempty"`
}

type skillsFile struct {
	Version int     `json:"version"`
	Items   []Skill `json:"items"`
}

// ChatMessage 持久化的一条聊天消息（只存稳定内容；流式中的空占位、临时错误不落盘）
type ChatMessage struct {
	Role      string `json:"role"` // user / assistant
	Content   string `json:"content"`
	Reasoning string `json:"reasoning,omitempty"`
}

// CtxRef AI 对话上下文的一条引用：Table 空 = 整库（注入表清单摘要），否则单表（注入完整 DDL）。
// 库/表可跨数据源跨库，dsId/dbName 必须随行；方言标记随行供系统提示的方言说明
type CtxRef struct {
	DsID    string `json:"dsId"`
	DbName  string `json:"dbName"`
	Table   string `json:"table,omitempty"`
	View    bool   `json:"view,omitempty"`
	Dialect string `json:"dialect,omitempty"` // mysql / postgres / sqlite；空 = 旧档按 MySQL 布尔推断
	MySQL   bool   `json:"mysql"`             // 旧字段：方言是否 MySQL，仅为旧存档兼容保留
}

// ChatSession 一个会话：消息 + 该会话独立选中的上下文（库/表引用）。
// UpdatedAt 只由后端维护（新会话填当前时间，已存在会话沿用原值），前端不传
type ChatSession struct {
	ID        string        `json:"id"`
	Title     string        `json:"title"`
	UpdatedAt time.Time     `json:"updatedAt"`
	Messages  []ChatMessage `json:"messages"`
	Contexts  []CtxRef      `json:"contexts"`
}

// ChatState 聊天面板状态：全部会话 + 活跃会话 id，重启后恢复
type ChatState struct {
	Sessions []ChatSession `json:"sessions"`
	ActiveID string        `json:"activeId"`
}

// chatFile chat.json 落盘形态。v1 是单一消息流，v2 起多会话；
// v1 的 messages 仅用于读旧文件迁移（写 v2 时恒为空，omitempty 不写出）
type chatFile struct {
	Version  int           `json:"version"`
	Sessions []ChatSession `json:"sessions"`
	ActiveID string        `json:"activeId"`
	Messages []ChatMessage `json:"messages,omitempty"`
}

func NewStore(dir string) (*Store, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, fmt.Errorf("创建配置目录失败: %w", err)
	}
	key, err := datasource.LoadOrCreateKey(dir)
	if err != nil {
		return nil, err
	}
	return &Store{dir: dir, key: key}, nil
}

// writeJSON 原子写整个文件
func writeJSON(path string, v any) error {
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return fmt.Errorf("序列化配置失败: %w", err)
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return fmt.Errorf("写入配置文件失败: %w", err)
	}
	if err := os.Rename(tmp, path); err != nil {
		return fmt.Errorf("替换配置文件失败: %w", err)
	}
	return nil
}

// readAiLocked 读 ai.json 并完成 v1→v2 迁移（文件不存在 = 全新安装的空态）
func (s *Store) readAiLocked() (aiFile, error) {
	b, err := os.ReadFile(filepath.Join(s.dir, "ai.json"))
	if errors.Is(err, os.ErrNotExist) {
		return aiFile{Provider: "deepseek", Providers: map[string]providerState{}}, nil
	}
	if err != nil {
		return aiFile{}, fmt.Errorf("读取 AI 配置失败: %w", err)
	}
	var f aiFile
	if err := json.Unmarshal(b, &f); err != nil {
		return aiFile{}, fmt.Errorf("解析 AI 配置失败: %w", err)
	}
	if f.Providers == nil { // v1：单一配置归到当时唯一的供应商名下
		p := f.Provider
		if p == "" {
			p = "deepseek"
		}
		f.Providers = map[string]providerState{p: {
			APIKeyEnc: f.V1ApiKeyEnc, Model: f.V1Model, Thinking: f.V1Thinking,
		}}
		f.Provider = p
	}
	return f, nil
}

func (s *Store) writeAiLocked(f aiFile) error {
	f.Version = 2
	if f.Provider == "" {
		f.Provider = "deepseek"
	}
	return writeJSON(filepath.Join(s.dir, "ai.json"), f)
}

// AiConfig 注册表与用户配置的合并视图（前端渲染供应商管理页用）
func (s *Store) AiConfig() (AiConfig, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	f, err := s.readAiLocked()
	if err != nil {
		return AiConfig{}, err
	}
	list := Providers()
	out := AiConfig{Active: f.Provider, Providers: make([]ProviderInfo, 0, len(list))}
	for _, p := range list {
		st, saved := f.Providers[p.ID]
		custom := st.Models
		if custom == nil {
			custom = []string{}
		}
		out.Providers = append(out.Providers, ProviderInfo{
			ID: p.ID, Name: p.Name, BaseURL: p.BaseURL, Models: p.Models,
			Thinking: p.Thinking, KeyURL: p.KeyURL,
			Model:        st.Model,
			ThinkingOn:   p.Thinking && (!saved || st.Thinking), // 未保存过时默认开
			HasKey:       st.APIKeyEnc != "",
			CustomModels: custom,
		})
	}
	return out, nil
}

// SaveProvider 保存某供应商的模型与思考开关；apiKey 留空表示沿用已保存的 Key。
// 模型名不在内置列表时自动收进该供应商的自定义模型，避免内置列表落后于供应商上新
func (s *Store) SaveProvider(id, model string, thinking bool, apiKey string) error {
	p, err := FindProvider(id)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	f, err := s.readAiLocked()
	if err != nil {
		return err
	}
	st := f.Providers[id]
	st.Model, st.Thinking = model, thinking
	if model != "" && !slices.Contains(p.Models, model) && !slices.Contains(st.Models, model) {
		st.Models = append(st.Models, model)
	}
	if apiKey != "" {
		enc, err := datasource.Encrypt(s.key, []byte(apiKey))
		if err != nil {
			return fmt.Errorf("加密 API Key 失败: %w", err)
		}
		st.APIKeyEnc = enc
	}
	f.Providers[id] = st
	return s.writeAiLocked(f)
}

// AddProviderModel 显式添加一个自定义模型（不改变当前选用）；空名、内置模型、重复添加拒绝
func (s *Store) AddProviderModel(id, model string) error {
	model = strings.TrimSpace(model)
	if model == "" {
		return errors.New("模型名不能为空")
	}
	p, err := FindProvider(id)
	if err != nil {
		return err
	}
	if slices.Contains(p.Models, model) {
		return errors.New("内置模型无需添加，直接选用即可：" + model)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	f, err := s.readAiLocked()
	if err != nil {
		return err
	}
	st := f.Providers[id]
	if slices.Contains(st.Models, model) {
		return errors.New("已存在该自定义模型：" + model)
	}
	st.Models = append(st.Models, model)
	f.Providers[id] = st
	return s.writeAiLocked(f)
}

// DeleteProviderModel 删除某供应商的自定义模型；内置模型与正在使用的模型拒绝删除
func (s *Store) DeleteProviderModel(id, model string) error {
	p, err := FindProvider(id)
	if err != nil {
		return err
	}
	if slices.Contains(p.Models, model) {
		return errors.New("内置模型不能删除")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	f, err := s.readAiLocked()
	if err != nil {
		return err
	}
	st := f.Providers[id]
	if st.Model == model {
		return errors.New("该模型正在使用，先切换到其他模型再删除")
	}
	if !slices.Contains(st.Models, model) {
		return errors.New("该自定义模型不存在: " + model)
	}
	st.Models = slices.DeleteFunc(st.Models, func(m string) bool { return m == model })
	f.Providers[id] = st
	return s.writeAiLocked(f)
}

// UseProvider 切换当前使用的供应商（需已配 Key 和模型）
func (s *Store) UseProvider(id string) error {
	if _, err := FindProvider(id); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	f, err := s.readAiLocked()
	if err != nil {
		return err
	}
	st := f.Providers[id]
	if st.APIKeyEnc == "" {
		return errors.New("该供应商还没配置 API Key")
	}
	if st.Model == "" {
		return errors.New("该供应商还没选择模型")
	}
	f.Provider = id
	return s.writeAiLocked(f)
}

// ProviderKey 某供应商已保存的 API Key（未配置时显式报错）
func (s *Store) ProviderKey(id string) (string, error) {
	if _, err := FindProvider(id); err != nil {
		return "", err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	f, err := s.readAiLocked()
	if err != nil {
		return "", err
	}
	st := f.Providers[id]
	if st.APIKeyEnc == "" {
		return "", errors.New("该供应商还没配置 API Key")
	}
	key, err := datasource.Decrypt(s.key, st.APIKeyEnc)
	if err != nil {
		return "", fmt.Errorf("解密 API Key 失败: %w", err)
	}
	return string(key), nil
}

// Active 当前供应商的调用信息（Key 解密后返回，只在本包与 App 层使用，不越过绑定层）
func (s *Store) Active() (ActiveAI, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	f, err := s.readAiLocked()
	if err != nil {
		return ActiveAI{}, err
	}
	p, err := FindProvider(f.Provider)
	if err != nil {
		return ActiveAI{}, err
	}
	st := f.Providers[f.Provider]
	if st.APIKeyEnc == "" {
		return ActiveAI{}, errors.New("当前供应商未配置 API Key，请先在 AI 设置里填写")
	}
	if st.Model == "" {
		return ActiveAI{}, errors.New("当前供应商未选择模型，请先在 AI 设置里选择")
	}
	key, err := datasource.Decrypt(s.key, st.APIKeyEnc)
	if err != nil {
		return ActiveAI{}, fmt.Errorf("解密 API Key 失败: %w", err)
	}
	return ActiveAI{Provider: p, Model: st.Model, APIKey: string(key), Thinking: st.Thinking}, nil
}

// Skills 全部技能
func (s *Store) Skills() ([]Skill, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, err := os.ReadFile(filepath.Join(s.dir, "skills.json"))
	if errors.Is(err, os.ErrNotExist) {
		return []Skill{}, nil
	}
	if err != nil {
		return nil, fmt.Errorf("读取技能配置失败: %w", err)
	}
	var f skillsFile
	if err := json.Unmarshal(b, &f); err != nil {
		return nil, fmt.Errorf("解析技能配置失败: %w", err)
	}
	if f.Items == nil {
		f.Items = []Skill{}
	}
	return f.Items, nil
}

// SaveSkill 新增或按 ID 更新（ID 空则生成）
func (s *Store) SaveSkill(sk *Skill) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	path := filepath.Join(s.dir, "skills.json")
	items, err := s.readSkillsLocked(path)
	if err != nil {
		return err
	}
	if sk.ID == "" {
		sk.ID = uuid.NewString()
		items = append(items, *sk)
	} else {
		found := false
		for i := range items {
			if items[i].ID == sk.ID {
				items[i] = *sk
				found = true
				break
			}
		}
		if !found {
			items = append(items, *sk)
		}
	}
	for i := range items {
		if items[i].ID == sk.ID {
			items[i].UpdatedAt = time.Now()
		}
	}
	return writeJSON(path, skillsFile{Version: 1, Items: items})
}

// DeleteSkill 按 ID 删除
func (s *Store) DeleteSkill(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	path := filepath.Join(s.dir, "skills.json")
	items, err := s.readSkillsLocked(path)
	if err != nil {
		return err
	}
	for i := range items {
		if items[i].ID == id {
			items = append(items[:i], items[i+1:]...)
			return writeJSON(path, skillsFile{Version: 1, Items: items})
		}
	}
	return fmt.Errorf("技能不存在（id=%s），可能已被删除", id)
}

func (s *Store) readSkillsLocked(path string) ([]Skill, error) {
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return []Skill{}, nil
	}
	if err != nil {
		return nil, fmt.Errorf("读取技能配置失败: %w", err)
	}
	var f skillsFile
	if err := json.Unmarshal(b, &f); err != nil {
		return nil, fmt.Errorf("解析技能配置失败: %w", err)
	}
	if f.Items == nil {
		f.Items = []Skill{}
	}
	return f.Items, nil
}

// readChatLocked 读 chat.json（文件不存在 = 空态），并修补空 slice 便于前端直接使用
func (s *Store) readChatLocked(path string) (chatFile, error) {
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return chatFile{}, nil
	}
	if err != nil {
		return chatFile{}, fmt.Errorf("读取聊天记录失败: %w", err)
	}
	var f chatFile
	if err := json.Unmarshal(b, &f); err != nil {
		return chatFile{}, fmt.Errorf("解析聊天记录失败: %w", err)
	}
	if f.Sessions == nil {
		f.Sessions = []ChatSession{}
	}
	for i := range f.Sessions {
		if f.Sessions[i].Messages == nil {
			f.Sessions[i].Messages = []ChatMessage{}
		}
		if f.Sessions[i].Contexts == nil {
			f.Sessions[i].Contexts = []CtxRef{}
		}
	}
	return f, nil
}

// ChatState 全部会话与活跃会话（文件不存在或无会话 = 空态）。
// v1 旧文件（单一消息流）读入时包装成一个会话并立即写盘 v2——迁移要生成会话 id，
// 不落盘的话下次保存重新迁移会生成不同 id，导致旧会话的 updatedAt 匹配不回
func (s *Store) ChatState() (ChatState, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	path := filepath.Join(s.dir, "chat.json")
	f, err := s.readChatLocked(path)
	if err != nil {
		return ChatState{}, err
	}
	if len(f.Sessions) == 0 && len(f.Messages) > 0 {
		mod := time.Now()
		if fi, err := os.Stat(path); err == nil {
			mod = fi.ModTime()
		}
		// v1 的表选择是裸表名（无 ds/db 信息），无法升级成 CtxRef，直接丢弃；消息无损
		f.Sessions = []ChatSession{{
			ID:        uuid.NewString(),
			Title:     deriveTitle(f.Messages),
			UpdatedAt: mod,
			Messages:  f.Messages,
		}}
		if err := writeJSON(path, chatFile{Version: 2, Sessions: f.Sessions}); err != nil {
			return ChatState{}, err
		}
	}
	return ChatState{Sessions: f.Sessions, ActiveID: f.ActiveID}, nil
}

// SaveChatState 覆盖保存全部会话与活跃会话 id。role 只接受 user / assistant，
// 会话 id 必须非空且唯一；空标题与新会话的 updatedAt 由后端补（已存在会话沿用原值）
func (s *Store) SaveChatState(st ChatState) error {
	seen := make(map[string]bool, len(st.Sessions))
	for _, ss := range st.Sessions {
		if ss.ID == "" {
			return errors.New("会话 id 不能为空")
		}
		if seen[ss.ID] {
			return fmt.Errorf("会话 id 重复: %q", ss.ID)
		}
		seen[ss.ID] = true
		for _, m := range ss.Messages {
			if m.Role != "user" && m.Role != "assistant" {
				return fmt.Errorf("消息 role 非法: %q", m.Role)
			}
		}
		for _, c := range ss.Contexts {
			if c.DsID == "" || c.DbName == "" {
				return fmt.Errorf("上下文引用缺少数据源或库: %+v", c)
			}
		}
		for i := range ss.Contexts {
			c := &ss.Contexts[i]
			if c.Dialect == "" { // 旧前端只传 MySQL 布尔，推断补齐
				if c.MySQL {
					c.Dialect = "mysql"
				} else {
					c.Dialect = "sqlite"
				}
			}
			c.MySQL = c.Dialect == "mysql" // 旧字段与 Dialect 保持一致，双向兼容
		}
	}
	if st.ActiveID != "" && !seen[st.ActiveID] {
		return fmt.Errorf("活跃会话不存在: %q", st.ActiveID)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	path := filepath.Join(s.dir, "chat.json")
	old, err := s.readChatLocked(path)
	if err != nil {
		return err
	}
	prev := make(map[string]time.Time, len(old.Sessions))
	for _, ss := range old.Sessions {
		prev[ss.ID] = ss.UpdatedAt
	}
	now := time.Now()
	for i := range st.Sessions {
		if t, ok := prev[st.Sessions[i].ID]; ok {
			st.Sessions[i].UpdatedAt = t
		} else {
			st.Sessions[i].UpdatedAt = now
			if st.Sessions[i].Title == "" {
				st.Sessions[i].Title = deriveTitle(st.Sessions[i].Messages)
			}
		}
	}
	return writeJSON(path, chatFile{Version: 2, Sessions: st.Sessions, ActiveID: st.ActiveID})
}

// deriveTitle 会话标题 = 首条用户消息：去首尾空白、截到首个换行、超 20 字补省略号
func deriveTitle(msgs []ChatMessage) string {
	for _, m := range msgs {
		if m.Role != "user" {
			continue
		}
		t := strings.TrimSpace(m.Content)
		if i := strings.IndexAny(t, "\r\n"); i >= 0 {
			t = t[:i]
		}
		if r := []rune(t); len(r) > 20 {
			return string(r[:20]) + "…"
		}
		return t
	}
	return ""
}

// WorkbenchState 上次的 SQL 工作台状态（无存档返回 nil，前端用空态）。
// 内容结构由前端定义与演进（含 v 版本号），后端只透传持久化——它没有
// chat.json 那类需要后端维护的不变量（时间/标题/role），建模只会双份维护
func (s *Store) WorkbenchState() (any, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, err := os.ReadFile(filepath.Join(s.dir, "workbench.json"))
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("读取工作台状态失败: %w", err)
	}
	var v any
	if err := json.Unmarshal(b, &v); err != nil {
		return nil, fmt.Errorf("解析工作台状态失败: %w", err)
	}
	return v, nil
}

// SaveWorkbenchState 整份覆盖保存 SQL 工作台状态
func (s *Store) SaveWorkbenchState(v any) error {
	if v == nil {
		return errors.New("工作台状态不能为空")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return writeJSON(filepath.Join(s.dir, "workbench.json"), v)
}

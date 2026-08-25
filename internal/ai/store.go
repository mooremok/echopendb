// AI 助手的本地配置：模型设置（Key 加密落盘）与技能（提示词片段，明文）。
// 与数据源配置共用同一配置目录和同一把 secret.key。
package ai

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/google/uuid"

	"echopendb/internal/datasource"
)

// Settings AI 设置的对外形态（不含明文 Key，HasKey 只表示是否已配置）
type Settings struct {
	Provider string `json:"provider"` // 目前仅 deepseek
	Model    string `json:"model"`
	Thinking bool   `json:"thinking"` // DeepSeek 思考模式
	HasKey   bool   `json:"hasKey"`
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

type settingsFile struct {
	Version   int    `json:"version"`
	Provider  string `json:"provider"`
	Model     string `json:"model"`
	Thinking  bool   `json:"thinking"`
	ApiKeyEnc string `json:"apiKeyEnc"`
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

// ChatState 聊天面板状态：聊天记录 + 上次选中的表上下文，重启后恢复
type ChatState struct {
	Messages []ChatMessage `json:"messages"`
	Tables   []string      `json:"tables"`
}

type chatFile struct {
	Version  int           `json:"version"`
	Messages []ChatMessage `json:"messages"`
	Tables   []string      `json:"tables"`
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

// Settings 返回设置与解密后的 API Key（Key 只在后端使用，不越过绑定层）
func (s *Store) Settings() (Settings, string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := Settings{Provider: "deepseek", Thinking: true}
	b, err := os.ReadFile(filepath.Join(s.dir, "ai.json"))
	if errors.Is(err, os.ErrNotExist) {
		return out, "", nil
	}
	if err != nil {
		return out, "", fmt.Errorf("读取 AI 配置失败: %w", err)
	}
	var f settingsFile
	if err := json.Unmarshal(b, &f); err != nil {
		return out, "", fmt.Errorf("解析 AI 配置失败: %w", err)
	}
	if f.Provider != "" {
		out.Provider = f.Provider
	}
	out.Model = f.Model
	out.Thinking = f.Thinking
	if f.ApiKeyEnc != "" {
		plain, err := datasource.Decrypt(s.key, f.ApiKeyEnc)
		if err != nil {
			return out, "", fmt.Errorf("解密 API Key 失败: %w", err)
		}
		out.HasKey = true
		return out, string(plain), nil
	}
	return out, "", nil
}

// SaveSettings 保存设置；apiKey 留空表示沿用已保存的 Key
func (s *Store) SaveSettings(provider, model string, thinking bool, apiKey string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	f := settingsFile{Version: 1, Provider: provider, Model: model, Thinking: thinking}
	path := filepath.Join(s.dir, "ai.json")
	b, err := os.ReadFile(path)
	if err == nil {
		var old settingsFile
		if json.Unmarshal(b, &old) == nil {
			f.ApiKeyEnc = old.ApiKeyEnc
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("读取 AI 配置失败: %w", err)
	}
	if apiKey != "" {
		enc, err := datasource.Encrypt(s.key, []byte(apiKey))
		if err != nil {
			return fmt.Errorf("加密 API Key 失败: %w", err)
		}
		f.ApiKeyEnc = enc
	}
	return writeJSON(path, f)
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

// ChatState 聊天记录与表上下文（文件不存在 = 尚无历史，返回空态）
func (s *Store) ChatState() (ChatState, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, err := os.ReadFile(filepath.Join(s.dir, "chat.json"))
	if errors.Is(err, os.ErrNotExist) {
		return ChatState{}, nil
	}
	if err != nil {
		return ChatState{}, fmt.Errorf("读取聊天记录失败: %w", err)
	}
	var f chatFile
	if err := json.Unmarshal(b, &f); err != nil {
		return ChatState{}, fmt.Errorf("解析聊天记录失败: %w", err)
	}
	if f.Messages == nil {
		f.Messages = []ChatMessage{}
	}
	if f.Tables == nil {
		f.Tables = []string{}
	}
	return ChatState{Messages: f.Messages, Tables: f.Tables}, nil
}

// SaveChatState 覆盖保存聊天记录与表上下文；role 只接受 user / assistant
func (s *Store) SaveChatState(st ChatState) error {
	for _, m := range st.Messages {
		if m.Role != "user" && m.Role != "assistant" {
			return fmt.Errorf("消息 role 非法: %q", m.Role)
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return writeJSON(filepath.Join(s.dir, "chat.json"), chatFile{
		Version:  1,
		Messages: st.Messages,
		Tables:   st.Tables,
	})
}

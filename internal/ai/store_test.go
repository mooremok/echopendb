package ai

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"echopendb/internal/datasource"
)

func newTestStore(t *testing.T) *Store {
	t.Helper()
	st, err := NewStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return st
}

func TestProviderConfigRoundtrip(t *testing.T) {
	s := newTestStore(t)
	// 全新安装：默认 deepseek，注册表内供应商全部未配置
	cfg, err := s.AiConfig()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Active != "deepseek" || len(cfg.Providers) != len(Providers()) {
		t.Fatalf("got active=%s providers=%d", cfg.Active, len(cfg.Providers))
	}

	// 保存两家配置；Key 留空 = 沿用已存
	if err := s.SaveProvider("glm", "glm-5.3", false, "sk-glm"); err != nil {
		t.Fatal(err)
	}
	if err := s.SaveProvider("glm", "glm-5", true, ""); err != nil {
		t.Fatal(err)
	}
	if err := s.SaveProvider("kimi", "kimi-k3", false, "sk-kimi"); err != nil {
		t.Fatal(err)
	}

	cfg, err = s.AiConfig()
	if err != nil {
		t.Fatal(err)
	}
	byID := map[string]ProviderInfo{}
	for _, p := range cfg.Providers {
		byID[p.ID] = p
	}
	if !byID["glm"].HasKey || byID["glm"].Model != "glm-5" || !byID["glm"].ThinkingOn {
		t.Fatalf("glm 配置往返不一致，got %+v", byID["glm"])
	}
	if byID["kimi"].Model != "kimi-k3" || byID["kimi"].ThinkingOn {
		t.Fatalf("kimi 不支持思考开关，ThinkingOn 应恒 false，got %+v", byID["kimi"])
	}
	if byID["minimax"].HasKey || byID["minimax"].Model != "" {
		t.Fatalf("未配置的供应商应为空态，got %+v", byID["minimax"])
	}

	// 未配齐 Key/模型不能设为当前；配齐后切换生效
	if err := s.UseProvider("minimax"); err == nil {
		t.Fatal("未配置就切换应报错")
	}
	if err := s.UseProvider("glm"); err != nil {
		t.Fatal(err)
	}
	act, err := s.Active()
	if err != nil {
		t.Fatal(err)
	}
	if act.Provider.ID != "glm" || act.Model != "glm-5" || !act.Thinking || act.APIKey != "sk-glm" {
		t.Fatalf("got %+v", act)
	}
	if key, err := s.ProviderKey("kimi"); err != nil || key != "sk-kimi" {
		t.Fatalf("ProviderKey 应解出已存 Key，got %q err=%v", key, err)
	}
	if _, err := s.ProviderKey("openai"); err == nil {
		t.Fatal("未配置 Key 应显式报错")
	}
	if err := s.SaveProvider("nope", "m", false, "k"); err == nil {
		t.Fatal("未知供应商应报错")
	}
}

func TestCustomModels(t *testing.T) {
	s := newTestStore(t)
	// 非内置模型保存时自动收录；内置模型不收录；重复保存不重复收录
	if err := s.SaveProvider("glm", "glm-my-finetune", true, "sk"); err != nil {
		t.Fatal(err)
	}
	if err := s.SaveProvider("glm", "glm-5.3", true, ""); err != nil {
		t.Fatal(err)
	}
	if err := s.SaveProvider("glm", "glm-my-finetune", true, ""); err != nil {
		t.Fatal(err)
	}
	cfg, err := s.AiConfig()
	if err != nil {
		t.Fatal(err)
	}
	var glm ProviderInfo
	for _, p := range cfg.Providers {
		if p.ID == "glm" {
			glm = p
		}
	}
	if len(glm.CustomModels) != 1 || glm.CustomModels[0] != "glm-my-finetune" {
		t.Fatalf("内置之外应恰好收录一条自定义模型，got %v", glm.CustomModels)
	}

	// 内置模型拒删；正在使用的自定义模型拒删；先切走再删成功
	if err := s.DeleteProviderModel("glm", "glm-5.3"); err == nil {
		t.Fatal("内置模型不能删除")
	}
	if err := s.DeleteProviderModel("glm", "glm-my-finetune"); err == nil {
		t.Fatal("使用中的模型不能删除")
	}
	if err := s.SaveProvider("glm", "glm-4.6", true, ""); err != nil {
		t.Fatal(err)
	}
	if err := s.DeleteProviderModel("glm", "glm-my-finetune"); err != nil {
		t.Fatal(err)
	}
	if err := s.DeleteProviderModel("glm", "glm-my-finetune"); err == nil {
		t.Fatal("已删除的自定义模型再删应报错")
	}
}

func TestAddProviderModel(t *testing.T) {
	s := newTestStore(t)
	if err := s.SaveProvider("kimi", "kimi-k3", false, "sk"); err != nil {
		t.Fatal(err)
	}
	// 显式添加不改变当前选用
	if err := s.AddProviderModel("kimi", "kimi-k4-preview"); err != nil {
		t.Fatal(err)
	}
	cfg, err := s.AiConfig()
	if err != nil {
		t.Fatal(err)
	}
	var kimi ProviderInfo
	for _, p := range cfg.Providers {
		if p.ID == "kimi" {
			kimi = p
		}
	}
	if len(kimi.CustomModels) != 1 || kimi.CustomModels[0] != "kimi-k4-preview" || kimi.Model != "kimi-k3" {
		t.Fatalf("添加后自定义列表应多一条且当前模型不变，got %+v", kimi)
	}
	// 空名 / 内置 / 重复 拒绝
	if err := s.AddProviderModel("kimi", "  "); err == nil {
		t.Fatal("空白模型名应报错")
	}
	if err := s.AddProviderModel("kimi", "kimi-k3"); err == nil {
		t.Fatal("内置模型添加应报错")
	}
	if err := s.AddProviderModel("kimi", "kimi-k4-preview"); err == nil {
		t.Fatal("重复添加应报错")
	}
	if err := s.AddProviderModel("nope", "m"); err == nil {
		t.Fatal("未知供应商应报错")
	}
}

func TestAiFileV1Migration(t *testing.T) {
	s := newTestStore(t)
	enc, err := datasource.Encrypt(s.key, []byte("sk-legacy"))
	if err != nil {
		t.Fatal(err)
	}
	v1 := `{"version":1,"provider":"deepseek","model":"deepseek-v4-pro","thinking":false,"apiKeyEnc":"` + enc + `"}`
	if err := os.WriteFile(filepath.Join(s.dir, "ai.json"), []byte(v1), 0o600); err != nil {
		t.Fatal(err)
	}

	// v1 单一配置迁移到 deepseek 名下，Key/模型/思考开关原样带过来
	act, err := s.Active()
	if err != nil {
		t.Fatal(err)
	}
	if act.Provider.ID != "deepseek" || act.Model != "deepseek-v4-pro" || act.Thinking || act.APIKey != "sk-legacy" {
		t.Fatalf("v1 迁移结果不对，got %+v", act)
	}

	// 任意一次保存都会把文件升到 v2，旧 Key 不丢
	if err := s.SaveProvider("kimi", "kimi-k3", false, "sk-new"); err != nil {
		t.Fatal(err)
	}
	if key, err := s.ProviderKey("deepseek"); err != nil || key != "sk-legacy" {
		t.Fatalf("升级 v2 后旧 Key 应保留，got %q err=%v", key, err)
	}
	b, err := os.ReadFile(filepath.Join(s.dir, "ai.json"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(b), `"version": 2`) || strings.Contains(string(b), `"apiKeyEnc":"`+enc+`"`) {
		t.Fatalf("应写出 v2 且顶层不再有 v1 字段，got %s", b)
	}
}

func TestSkillsCRUD(t *testing.T) {
	s := newTestStore(t)
	skills, err := s.Skills()
	if err != nil {
		t.Fatal(err)
	}
	if len(skills) != 0 {
		t.Fatalf("初始应为空，got %d", len(skills))
	}

	sk := Skill{Name: "SQL 专家", Content: "生成 SQL 时给出性能建议"}
	if err := s.SaveSkill(&sk); err != nil {
		t.Fatal(err)
	}
	if sk.ID == "" {
		t.Fatal("新增应回填 ID")
	}

	sk.Content = "生成 SQL 时标注索引使用情况"
	if err := s.SaveSkill(&sk); err != nil {
		t.Fatal(err)
	}
	skills, err = s.Skills()
	if err != nil {
		t.Fatal(err)
	}
	if len(skills) != 1 || skills[0].Content != "生成 SQL 时标注索引使用情况" {
		t.Fatalf("更新后应只剩一条且内容已变，got %+v", skills)
	}

	if err := s.DeleteSkill(sk.ID); err != nil {
		t.Fatal(err)
	}
	skills, err = s.Skills()
	if err != nil {
		t.Fatal(err)
	}
	if len(skills) != 0 {
		t.Fatalf("删除后应为空，got %d", len(skills))
	}
	if err := s.DeleteSkill(sk.ID); err == nil {
		t.Fatal("删除不存在的技能应报错")
	}
}

func TestChatStateRoundtrip(t *testing.T) {
	s := newTestStore(t)
	st, err := s.ChatState()
	if err != nil {
		t.Fatal(err)
	}
	if len(st.Sessions) != 0 {
		t.Fatalf("未保存过时应为空态，got %+v", st)
	}

	// 会话 1：无标题，保存时后端按首条用户消息补；会话 2：前端已带标题则沿用
	want := ChatState{
		Sessions: []ChatSession{
			{ID: "s1", Messages: []ChatMessage{
				{Role: "user", Content: "这两张表怎么关联？"},
				{Role: "assistant", Content: "用 order_id 关联。", Reasoning: "先看 DDL"},
			}, Contexts: []CtxRef{
				{DsID: "ds1", DbName: "demo", Table: "orders", MySQL: true},
				{DsID: "ds1", DbName: "demo"}, // 库级（Table 空）
			}},
			{ID: "s2", Title: "自定义标题", Messages: []ChatMessage{
				{Role: "user", Content: "写个迁移 SQL"},
			}},
		},
		ActiveID: "s1",
	}
	if err := s.SaveChatState(want); err != nil {
		t.Fatal(err)
	}
	got, err := s.ChatState()
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Sessions) != 2 || got.ActiveID != "s1" {
		t.Fatalf("往返不一致，got %+v", got)
	}
	s1 := got.Sessions[0]
	if len(s1.Messages) != 2 || s1.Messages[1] != want.Sessions[0].Messages[1] || len(s1.Contexts) != 2 {
		t.Fatalf("会话内容往返不一致，got %+v", s1)
	}
	if s1.Contexts[1] != (CtxRef{DsID: "ds1", DbName: "demo", Dialect: "sqlite"}) {
		t.Fatalf("库级引用 Table 应为空且不带 view，got %+v", s1.Contexts[1])
	}
	if s1.Contexts[0] != (CtxRef{DsID: "ds1", DbName: "demo", Table: "orders", Dialect: "mysql", MySQL: true}) {
		t.Fatalf("表级引用的方言归一不符，got %+v", s1.Contexts[0])
	}
	if s1.Title != "这两张表怎么关联？" {
		t.Fatalf("空标题应由后端按首条用户消息补，got %q", s1.Title)
	}
	if got.Sessions[1].Title != "自定义标题" {
		t.Fatalf("已有标题不应被覆盖，got %q", got.Sessions[1].Title)
	}
	if s1.UpdatedAt.IsZero() {
		t.Fatal("新会话的 updatedAt 应由后端填")
	}
	firstUpdated := s1.UpdatedAt

	// 再次保存：已存在会话沿用原 updatedAt，前端不传时间也不会归零
	want.Sessions[0].Messages = append(want.Sessions[0].Messages, ChatMessage{Role: "user", Content: "再加个索引"})
	if err := s.SaveChatState(want); err != nil {
		t.Fatal(err)
	}
	got, err = s.ChatState()
	if err != nil {
		t.Fatal(err)
	}
	if !got.Sessions[0].UpdatedAt.Equal(firstUpdated) {
		t.Fatalf("已存在会话应沿用原 updatedAt，got %v want %v", got.Sessions[0].UpdatedAt, firstUpdated)
	}

	// 非法 role / 空会话 id / 重复 id / 悬空 activeId / 缺 ds 的上下文必须显式拒绝，且不落盘
	bad := ChatState{Sessions: []ChatSession{
		{ID: "x", Messages: []ChatMessage{{Role: "system", Content: "x"}}},
	}}
	if err := s.SaveChatState(bad); err == nil {
		t.Fatal("role=system 应报错")
	}
	if err := s.SaveChatState(ChatState{Sessions: []ChatSession{{Messages: nil}}}); err == nil {
		t.Fatal("会话 id 为空应报错")
	}
	if err := s.SaveChatState(ChatState{Sessions: []ChatSession{{ID: "dup"}, {ID: "dup"}}}); err == nil {
		t.Fatal("会话 id 重复应报错")
	}
	if err := s.SaveChatState(ChatState{Sessions: want.Sessions, ActiveID: "nope"}); err == nil {
		t.Fatal("activeId 指向不存在的会话应报错")
	}
	if err := s.SaveChatState(ChatState{Sessions: []ChatSession{
		{ID: "y", Contexts: []CtxRef{{DbName: "demo", Table: "t"}}},
	}}); err == nil {
		t.Fatal("上下文引用缺数据源应报错")
	}
	got, err = s.ChatState()
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Sessions) != 2 || len(got.Sessions[0].Messages) != 3 {
		t.Fatalf("被拒绝的保存不应影响已存内容，got %+v", got)
	}
}

// 工作台状态后端透传持久化：无存档 nil，往返内容不变，空值显式拒绝
func TestWorkbenchStateRoundtrip(t *testing.T) {
	s := newTestStore(t)
	got, err := s.WorkbenchState()
	if err != nil {
		t.Fatal(err)
	}
	if got != nil {
		t.Fatalf("无存档应返回 nil，got %+v", got)
	}
	want := map[string]any{"v": float64(1), "doc": "SELECT 1;", "activeKey": "0"}
	if err := s.SaveWorkbenchState(want); err != nil {
		t.Fatal(err)
	}
	got, err = s.WorkbenchState()
	if err != nil {
		t.Fatal(err)
	}
	m, ok := got.(map[string]any)
	if !ok || m["doc"] != "SELECT 1;" || m["v"] != float64(1) {
		t.Fatalf("往返不一致，got %+v", got)
	}
	if err := s.SaveWorkbenchState(nil); err == nil {
		t.Fatal("空状态应报错")
	}
}

// v1 旧文件（单一消息流）读入时自动包装成一个会话并落盘 v2；
// 包装会话再次保存时 updatedAt 应沿用迁移时间而非重置为 now；
// v1 的裸表名选择无 ds/db 信息，迁移时丢弃
func TestChatStateV1Migration(t *testing.T) {
	s := newTestStore(t)
	path := filepath.Join(s.dir, "chat.json")
	if err := os.WriteFile(path, []byte(`{"version":1,"messages":[`+
		`{"role":"user","content":"帮我看看 orders 表\n第二行"},{"role":"assistant","content":"好"}`+
		`],"tables":["orders"]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	migrated, err := s.ChatState()
	if err != nil {
		t.Fatal(err)
	}
	if len(migrated.Sessions) != 1 {
		t.Fatalf("v1 应迁移成 1 个会话，got %+v", migrated)
	}
	ms := migrated.Sessions[0]
	if ms.ID == "" || ms.Title != "帮我看看 orders 表" || len(ms.Contexts) != 0 || ms.UpdatedAt.IsZero() {
		t.Fatalf("迁移会话字段不完整（表选择应丢弃），got %+v", ms)
	}
	// 迁移必须立即落盘 v2（否则下次保存重新迁移生成不同 id，时间匹配不回）
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(b), `"version": 2`) {
		t.Fatalf("迁移后文件应为 v2，got %s", b)
	}
	// 再读一次：id 稳定
	again, err := s.ChatState()
	if err != nil {
		t.Fatal(err)
	}
	if again.Sessions[0].ID != ms.ID {
		t.Fatalf("迁移会话 id 应稳定，got %q want %q", again.Sessions[0].ID, ms.ID)
	}
	// 保存（前端不传时间）：迁移会话沿用迁移时的 updatedAt
	again.Sessions[0].Messages = append(again.Sessions[0].Messages, ChatMessage{Role: "user", Content: "继续"})
	if err := s.SaveChatState(again); err != nil {
		t.Fatal(err)
	}
	final, err := s.ChatState()
	if err != nil {
		t.Fatal(err)
	}
	if !final.Sessions[0].UpdatedAt.Equal(ms.UpdatedAt) {
		t.Fatalf("迁移会话保存后 updatedAt 应沿用，got %v want %v", final.Sessions[0].UpdatedAt, ms.UpdatedAt)
	}
}

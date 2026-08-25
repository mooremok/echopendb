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
	if len(st.Messages) != 0 || len(st.Tables) != 0 {
		t.Fatalf("未保存过时应为空态，got %+v", st)
	}

	want := ChatState{
		Messages: []ChatMessage{
			{Role: "user", Content: "这两张表怎么关联？"},
			{Role: "assistant", Content: "用 order_id 关联。", Reasoning: "先看 DDL"},
		},
		Tables: []string{"orders", "order_items"},
	}
	if err := s.SaveChatState(want); err != nil {
		t.Fatal(err)
	}
	got, err := s.ChatState()
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Messages) != 2 || got.Messages[1] != want.Messages[1] || len(got.Tables) != 2 || got.Tables[0] != "orders" {
		t.Fatalf("往返不一致，got %+v", got)
	}

	// 非法 role 必须显式拒绝，且不落盘
	bad := ChatState{Messages: []ChatMessage{{Role: "system", Content: "x"}}}
	if err := s.SaveChatState(bad); err == nil {
		t.Fatal("role=system 应报错")
	}
	got, err = s.ChatState()
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Messages) != 2 {
		t.Fatalf("被拒绝的保存不应影响已存内容，got %+v", got)
	}
}

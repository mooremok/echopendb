package ai

import (
	"testing"
)

func newTestStore(t *testing.T) *Store {
	t.Helper()
	st, err := NewStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return st
}

func TestSettingsRoundtrip(t *testing.T) {
	s := newTestStore(t)
	got, key, err := s.Settings()
	if err != nil {
		t.Fatal(err)
	}
	if key != "" || got.HasKey {
		t.Fatal("未保存过 Key 时 HasKey 应为 false")
	}

	if err := s.SaveSettings("deepseek", "deepseek-v4-flash", true, "sk-abc"); err != nil {
		t.Fatal(err)
	}
	got, key, err = s.Settings()
	if err != nil {
		t.Fatal(err)
	}
	if !got.HasKey || key != "sk-abc" || got.Model != "deepseek-v4-flash" || !got.Thinking {
		t.Fatalf("got %+v key=%q", got, key)
	}

	// Key 留空 = 沿用旧 Key
	if err := s.SaveSettings("deepseek", "deepseek-v4-pro", false, ""); err != nil {
		t.Fatal(err)
	}
	got, key, err = s.Settings()
	if err != nil {
		t.Fatal(err)
	}
	if !got.HasKey || key != "sk-abc" || got.Model != "deepseek-v4-pro" || got.Thinking {
		t.Fatalf("got %+v key=%q", got, key)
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

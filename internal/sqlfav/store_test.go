package sqlfav

import (
	"testing"
)

func TestStoreCRUD(t *testing.T) {
	st, err := NewStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}

	// 新增：ID 与时间戳补齐，表空列表不落 null
	f := Fav{Name: "查用户", SQL: "SELECT * FROM users", Db: "demo", Mysql: true}
	if err := st.Save(&f); err != nil {
		t.Fatal(err)
	}
	if f.ID == "" || f.UpdatedAt.IsZero() {
		t.Fatalf("新增后应补齐 ID 与时间戳： %+v", f)
	}
	list, _ := st.List()
	if len(list) != 1 || list[0].Tables == nil {
		t.Fatalf("落盘后应有一条且 Tables 非空列表：%+v", list)
	}

	// 更新：内容替换、创建时间不丢
	f.SQL = "SELECT id FROM users"
	if err := st.Save(&f); err != nil {
		t.Fatal(err)
	}
	list, _ = st.List()
	if len(list) != 1 || list[0].SQL != "SELECT id FROM users" || !list[0].CreatedAt.Equal(f.CreatedAt) {
		t.Fatalf("更新后应仍是一条且创建时间保留：%+v", list)
	}

	// 删除与重复删除
	if err := st.Delete(f.ID); err != nil {
		t.Fatal(err)
	}
	list, _ = st.List()
	if len(list) != 0 {
		t.Fatalf("删除后应为空：%+v", list)
	}
	if err := st.Delete(f.ID); err == nil {
		t.Fatal("删除不存在的收藏应报错")
	}

	// 更新不存在的 ID 应报错
	if err := st.Save(&Fav{ID: "nope", Name: "x", SQL: "x"}); err == nil {
		t.Fatal("更新不存在的 ID 应报错")
	}
}

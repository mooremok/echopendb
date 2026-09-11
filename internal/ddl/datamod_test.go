package ddl

import (
	"reflect"
	"testing"
)

func sp(s string) *string { return &s }

func TestBuildDataChanges(t *testing.T) {
	cases := []struct {
		name   string
		dialect string
		table  string
		ch     DataChanges
		want   []string
		errMsg string
	}{
		{
			name:  "改一列，单主键定位",
			dialect: "mysql",
			table: "users",
			ch: DataChanges{Updates: []UpdateChange{{
				Keys: []Cell{{Col: "id", Val: sp("7")}},
				Sets: []Cell{{Col: "name", Val: sp("李四")}},
			}}},
			want: []string{"UPDATE `users` SET `name` = '李四' WHERE `id` = '7';"},
		},
		{
			name:  "多列与 NULL，联合主键",
			dialect: "mysql",
			table: "t",
			ch: DataChanges{Updates: []UpdateChange{{
				Keys: []Cell{{Col: "a", Val: sp("1")}, {Col: "b", Val: sp("2")}},
				Sets: []Cell{{Col: "x", Val: nil}, {Col: "y", Val: sp("")}},
			}}},
			want: []string{"UPDATE `t` SET `x` = NULL, `y` = '' WHERE `a` = '1' AND `b` = '2';"},
		},
		{
			name:  "删除行",
			dialect: "mysql",
			table: "t",
			ch: DataChanges{Deletes: []KeyChange{{Keys: []Cell{{Col: "id", Val: sp("3")}}}}},
			want: []string{"DELETE FROM `t` WHERE `id` = '3';"},
		},
		{
			name:  "新增行只写填了的列",
			dialect: "mysql",
			table: "t",
			ch: DataChanges{Inserts: []InsertChange{{
				Cells: []Cell{{Col: "name", Val: sp("a'b\\c")}, {Col: "note", Val: nil}},
			}}},
			want: []string{"INSERT INTO `t` (`name`, `note`) VALUES ('a''b\\\\c', NULL);"},
		},
		{
			name:  "SQLite 反斜杠不转义、双引号标识符",
			dialect: "sqlite",
			table: `my "table"`,
			ch: DataChanges{Updates: []UpdateChange{{
				Keys: []Cell{{Col: "id", Val: sp("1")}},
				Sets: []Cell{{Col: "path", Val: sp(`C:\dir`)}},
			}}},
			want: []string{`UPDATE "my ""table""" SET "path" = 'C:\dir' WHERE "id" = '1';`},
		},
		{
			name:  "空改动返回空切片",
			dialect: "mysql",
			table: "t",
			ch: DataChanges{Updates: []UpdateChange{{
				Keys: []Cell{{Col: "id", Val: sp("1")}},
			}}},
			want: []string{},
		},
		{
			name:   "表名为空",
			dialect: "mysql",
			ch:     DataChanges{Deletes: []KeyChange{{Keys: []Cell{{Col: "id", Val: sp("1")}}}}},
			errMsg: "表名不能为空",
		},
		{
			name:   "删除缺少主键",
			dialect: "mysql",
			table:  "t",
			ch:     DataChanges{Deletes: []KeyChange{{}}},
			errMsg: "删除行缺少主键值",
		},
		{
			name:   "更新缺少主键",
			dialect: "mysql",
			table:  "t",
			ch:     DataChanges{Updates: []UpdateChange{{Sets: []Cell{{Col: "x", Val: sp("1")}}}}},
			errMsg: "更新行缺少主键值",
		},
		{
			name:   "新增没有任何列",
			dialect: "mysql",
			table:  "t",
			ch:     DataChanges{Inserts: []InsertChange{{}}},
			errMsg: "新增行没有填写任何列",
		},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got, err := BuildDataChanges(c.dialect, c.table, c.ch)
			if c.errMsg != "" {
				if err == nil || err.Error() != c.errMsg {
					t.Fatalf("期望错误 %q，得到 %v", c.errMsg, err)
				}
				return
			}
			if err != nil {
				t.Fatalf("不期望错误: %v", err)
			}
			if !reflect.DeepEqual(got, c.want) {
				t.Fatalf("语句不匹配:\n got  %q\n want %q", got, c.want)
			}
		})
	}
}

// 数据网格「直接改数据」的 DML 生成（只生成不执行）。
// 行的定位一律靠主键；没有主键的表前端不允许进入编辑模式。
package ddl

import (
	"errors"
	"strings"
)

// Cell 一个单元格。Col 是列名，Val 为 nil 表示 NULL；
// 值一律按字符串传递，由数据库按列类型转换（BIGINT 等大数不会在前端丢精度）。
type Cell struct {
	Col string  `json:"col"`
	Val *string `json:"val"`
}

// UpdateChange 改一行：Keys 用主键原值定位（改了主键列时 WHERE 仍用旧值），Sets 只含被改的列
type UpdateChange struct {
	Keys []Cell `json:"keys"`
	Sets []Cell `json:"sets"`
}

// InsertChange 新增一行：Cells 只含要写入的列（留空的列不出现，由库端默认值兜底）
type InsertChange struct {
	Cells []Cell `json:"cells"`
}

// KeyChange 删除一行
type KeyChange struct {
	Keys []Cell `json:"keys"`
}

// DataChanges 数据网格一次保存收集到的全部改动
type DataChanges struct {
	Updates []UpdateChange `json:"updates"`
	Inserts []InsertChange `json:"inserts"`
	Deletes []KeyChange    `json:"deletes"`
}

// escVal 字符串字面量转义。MySQL 默认 sql_mode 下反斜杠是转义符要先翻倍；
// SQLite/PostgreSQL 是标准 SQL，反斜杠无特殊含义，翻倍会把脏数据写进去。
func escVal(s string, dialect string) string {
	if dialect == DialectMysql {
		return escStr(s)
	}
	return strings.ReplaceAll(s, "'", "''")
}

func cellVal(c Cell, dialect string) string {
	if c.Val == nil {
		return "NULL"
	}
	return "'" + escVal(*c.Val, dialect) + "'"
}

func whereOf(keys []Cell, dialect string) string {
	parts := make([]string, len(keys))
	for i, k := range keys {
		parts[i] = quote(dialect, k.Col) + " = " + cellVal(k, dialect)
	}
	return strings.Join(parts, " AND ")
}

// BuildDataChanges 生成语句，顺序固定为删除 → 更新 → 新增（与前端逐条执行的进度对账用同一顺序）。
// 没有改动的项会被跳过；返回空切片表示无可执行语句。dialect 取 ddl.DialectXxx 常量
func BuildDataChanges(dialect string, table string, ch DataChanges) ([]string, error) {
	table = strings.TrimSpace(table)
	if table == "" {
		return nil, errors.New("表名不能为空")
	}
	stmts := make([]string, 0, len(ch.Deletes)+len(ch.Updates)+len(ch.Inserts))
	for _, d := range ch.Deletes {
		if len(d.Keys) == 0 {
			return nil, errors.New("删除行缺少主键值")
		}
		stmts = append(stmts, "DELETE FROM "+quote(dialect, table)+" WHERE "+whereOf(d.Keys, dialect)+";")
	}
	for _, u := range ch.Updates {
		if len(u.Keys) == 0 {
			return nil, errors.New("更新行缺少主键值")
		}
		if len(u.Sets) == 0 {
			continue
		}
		sets := make([]string, len(u.Sets))
		for i, c := range u.Sets {
			sets[i] = quote(dialect, c.Col) + " = " + cellVal(c, dialect)
		}
		stmts = append(stmts, "UPDATE "+quote(dialect, table)+" SET "+strings.Join(sets, ", ")+" WHERE "+whereOf(u.Keys, dialect)+";")
	}
	for _, ins := range ch.Inserts {
		if len(ins.Cells) == 0 {
			return nil, errors.New("新增行没有填写任何列")
		}
		cols := make([]string, len(ins.Cells))
		vals := make([]string, len(ins.Cells))
		for i, c := range ins.Cells {
			cols[i] = quote(dialect, c.Col)
			vals[i] = cellVal(c, dialect)
		}
		stmts = append(stmts, "INSERT INTO "+quote(dialect, table)+" ("+strings.Join(cols, ", ")+") VALUES ("+strings.Join(vals, ", ")+");")
	}
	return stmts, nil
}

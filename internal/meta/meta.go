// Package meta 提供对象树所需的方言元数据查询：
// MySQL 走 information_schema，SQLite 走 sqlite_master / PRAGMA。
package meta

import (
	"database/sql"
	"fmt"
	"strings"

	"echopendb/internal/datasource"
)

// TableInfo 表或视图
type TableInfo struct {
	Name    string `json:"name"`
	Type    string `json:"type"` // table | view
	Comment string `json:"comment"`
}

// ColumnInfo 列。Default 为 nil 表示无默认值；Key 用 MySQL 风格（PRI/UNI/MUL，SQLite 仅 PRI）
type ColumnInfo struct {
	Name     string  `json:"name"`
	Type     string  `json:"type"`
	Nullable bool    `json:"nullable"`
	Key      string  `json:"key"`
	Default  *string `json:"default"`
	Comment  string  `json:"comment"`
}

// ListDatabases 列库。SQLite 单文件库固定返回 ["main"]。
func ListDatabases(db *sql.DB, dsType datasource.Type) ([]string, error) {
	if dsType == datasource.TypeSQLite {
		return []string{"main"}, nil
	}
	rows, err := db.Query(`SELECT schema_name FROM information_schema.schemata ORDER BY schema_name`)
	if err != nil {
		return nil, fmt.Errorf("查询库列表失败: %w", err)
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, fmt.Errorf("读取库列表失败: %w", err)
		}
		out = append(out, name)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("读取库列表失败: %w", err)
	}
	return out, nil
}

// ListTables 列指定库下的表与视图（按名称排序）。SQLite 忽略 schema（单库）。
func ListTables(db *sql.DB, dsType datasource.Type, schema string) ([]TableInfo, error) {
	var rows *sql.Rows
	var err error
	if dsType == datasource.TypeSQLite {
		rows, err = db.Query(`SELECT name, type FROM sqlite_master
			WHERE type IN ('table','view') AND name NOT LIKE 'sqlite\_%' ESCAPE '\'
			ORDER BY name`)
	} else {
		rows, err = db.Query(`SELECT table_name, table_type, COALESCE(table_comment,'')
			FROM information_schema.tables WHERE table_schema = ? ORDER BY table_name`, schema)
	}
	if err != nil {
		return nil, fmt.Errorf("查询表列表失败: %w", err)
	}
	defer rows.Close()
	var out []TableInfo
	for rows.Next() {
		var t TableInfo
		var typ string
		if dsType == datasource.TypeSQLite {
			if err := rows.Scan(&t.Name, &typ); err != nil {
				return nil, fmt.Errorf("读取表列表失败: %w", err)
			}
		} else {
			if err := rows.Scan(&t.Name, &typ, &t.Comment); err != nil {
				return nil, fmt.Errorf("读取表列表失败: %w", err)
			}
		}
		t.Type = "table"
		if strings.EqualFold(typ, "view") {
			t.Type = "view"
		}
		out = append(out, t)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("读取表列表失败: %w", err)
	}
	return out, nil
}

// ListColumns 列出表的列（按定义顺序）。SQLite 忽略 schema。
func ListColumns(db *sql.DB, dsType datasource.Type, schema, table string) ([]ColumnInfo, error) {
	var rows *sql.Rows
	var err error
	if dsType == datasource.TypeSQLite {
		// 表名来自本包 ListTables 的结果，仍做引号转义防注入
		q := fmt.Sprintf(`PRAGMA table_info("%s")`, strings.ReplaceAll(table, `"`, `""`))
		rows, err = db.Query(q)
	} else {
		rows, err = db.Query(`SELECT column_name, column_type, is_nullable,
			COALESCE(column_key,''), column_default, COALESCE(column_comment,'')
			FROM information_schema.columns
			WHERE table_schema = ? AND table_name = ? ORDER BY ordinal_position`, schema, table)
	}
	if err != nil {
		return nil, fmt.Errorf("查询列信息失败: %w", err)
	}
	defer rows.Close()
	var out []ColumnInfo
	for rows.Next() {
		var c ColumnInfo
		var nullable string
		var def sql.NullString
		if dsType == datasource.TypeSQLite {
			var cid, notNull, pk int
			if err := rows.Scan(&cid, &c.Name, &c.Type, &notNull, &def, &pk); err != nil {
				return nil, fmt.Errorf("读取列信息失败: %w", err)
			}
			c.Nullable = notNull == 0
			if pk > 0 {
				c.Key = "PRI"
			}
		} else {
			if err := rows.Scan(&c.Name, &c.Type, &nullable, &c.Key, &def, &c.Comment); err != nil {
				return nil, fmt.Errorf("读取列信息失败: %w", err)
			}
			c.Nullable = nullable == "YES"
		}
		if def.Valid {
			v := def.String
			c.Default = &v
		}
		out = append(out, c)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("读取列信息失败: %w", err)
	}
	return out, nil
}

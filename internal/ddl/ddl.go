// Package ddl 生成可视化建表/改表的 DDL（只生成不执行）。
// 标识符转义：MySQL 反引号内反引号翻倍，SQLite 双引号内双引号翻倍。
package ddl

import (
	"errors"
	"fmt"
	"strings"
)

// OrigCol 库中已有列的快照（改表 diff 的对照基线），字段含义与 ColSpec 相同
type OrigCol struct {
	Name     string `json:"name"`
	Type     string `json:"type"`
	Nullable bool   `json:"nullable"`
	Default  string `json:"default"`
	Comment  string `json:"comment"`
	Auto     bool   `json:"auto"`
}

// ColSpec 设计器中的一列。Orig 非空表示这一行对应库中已有的列。
type ColSpec struct {
	Name     string   `json:"name"`
	Type     string   `json:"type"`
	Nullable bool     `json:"nullable"`
	Default  string   `json:"default"` // 原样拼到 DEFAULT 之后（如 0 / 'x' / CURRENT_TIMESTAMP）
	Comment  string   `json:"comment"`
	Auto     bool     `json:"auto"`
	PK       bool     `json:"pk"`
	Orig     *OrigCol `json:"orig"`
}

// Request 生成请求。Alter=true 时 OrigColumns 是打开设计器时的原列快照（含随后被删掉的列）
type Request struct {
	Alter       bool      `json:"alter"`
	Mysql       bool      `json:"mysql"`
	Table       string    `json:"table"`
	Comment     string    `json:"comment"` // 仅建表且 MySQL 生成表注释
	Columns     []ColSpec `json:"columns"`
	OrigColumns []OrigCol `json:"origColumns"`
}

func quote(name string, mysql bool) string {
	if mysql {
		return "`" + strings.ReplaceAll(name, "`", "``") + "`"
	}
	return `"` + strings.ReplaceAll(name, `"`, `""`) + `"`
}

func escComment(s string) string {
	return strings.ReplaceAll(s, "'", "''")
}

func (c ColSpec) def(mysql bool) string {
	var b strings.Builder
	fmt.Fprintf(&b, "%s %s", quote(c.Name, mysql), strings.TrimSpace(c.Type))
	if !c.Nullable {
		b.WriteString(" NOT NULL")
	}
	if d := strings.TrimSpace(c.Default); d != "" {
		b.WriteString(" DEFAULT " + d)
	}
	if mysql && c.Auto {
		b.WriteString(" AUTO_INCREMENT")
	}
	if mysql && strings.TrimSpace(c.Comment) != "" {
		fmt.Fprintf(&b, " COMMENT '%s'", escComment(c.Comment))
	}
	return b.String()
}

// norm 归一化后比较列定义：MySQL 回显的类型大小写/空白与用户输入不一致时不算变更
func norm(s string) string {
	return strings.ToLower(strings.Join(strings.Fields(s), " "))
}

func validate(c ColSpec, seen map[string]bool) error {
	if strings.TrimSpace(c.Name) == "" {
		return errors.New("列名不能为空")
	}
	if seen[c.Name] {
		return fmt.Errorf("列名重复：%s", c.Name)
	}
	seen[c.Name] = true
	if strings.TrimSpace(c.Type) == "" {
		return fmt.Errorf("列 %s 的类型不能为空", c.Name)
	}
	return nil
}

// Build 生成 DDL。建表返回单条 CREATE TABLE；改表返回逐条 ALTER（分号分隔），无变更时报错
func Build(req Request) (string, error) {
	if strings.TrimSpace(req.Table) == "" {
		return "", errors.New("表名不能为空")
	}
	if req.Alter {
		return buildAlter(req)
	}
	return buildCreate(req)
}

func buildCreate(req Request) (string, error) {
	if len(req.Columns) == 0 {
		return "", errors.New("至少需要一列")
	}
	seen := map[string]bool{}
	var defs []string
	var pks []string
	for _, c := range req.Columns {
		if err := validate(c, seen); err != nil {
			return "", err
		}
		if c.PK {
			pks = append(pks, quote(c.Name, req.Mysql))
		}
		defs = append(defs, "  "+c.def(req.Mysql))
	}
	if len(pks) > 0 {
		defs = append(defs, "  PRIMARY KEY ("+strings.Join(pks, ", ")+")")
	}
	tail := ""
	if req.Mysql && strings.TrimSpace(req.Comment) != "" {
		tail = fmt.Sprintf(" COMMENT='%s'", escComment(req.Comment))
	}
	return fmt.Sprintf("CREATE TABLE %s (\n%s\n)%s;", quote(req.Table, req.Mysql), strings.Join(defs, ",\n"), tail), nil
}

func buildAlter(req Request) (string, error) {
	t := quote(req.Table, req.Mysql)
	seen := map[string]bool{}
	survivors := map[string]bool{}
	var stmts []string
	for _, c := range req.Columns {
		if err := validate(c, seen); err != nil {
			return "", err
		}
		if c.Orig != nil {
			survivors[c.Orig.Name] = true
		}
		switch {
		case c.Orig == nil:
			stmts = append(stmts, fmt.Sprintf("ALTER TABLE %s ADD COLUMN %s;", t, c.def(req.Mysql)))
		case c.Orig.Name != c.Name:
			if req.Mysql {
				stmts = append(stmts, fmt.Sprintf("ALTER TABLE %s CHANGE COLUMN %s %s;", t, quote(c.Orig.Name, true), c.def(true)))
			} else {
				stmts = append(stmts, fmt.Sprintf("ALTER TABLE %s RENAME COLUMN %s TO %s;", t, quote(c.Orig.Name, false), quote(c.Name, false)))
			}
		case norm(c.def(req.Mysql)) != norm((ColSpec{
			Name: c.Orig.Name, Type: c.Orig.Type, Nullable: c.Orig.Nullable,
			Default: c.Orig.Default, Comment: c.Orig.Comment, Auto: c.Orig.Auto,
		}).def(req.Mysql)):
			if !req.Mysql {
				return "", fmt.Errorf("SQLite 不支持修改列属性（列 %s），仅支持新增/删除列、修改列名", c.Name)
			}
			stmts = append(stmts, fmt.Sprintf("ALTER TABLE %s MODIFY COLUMN %s;", t, c.def(req.Mysql)))
		}
	}
	// 原快照里有、设计器里被删掉的列
	for _, o := range req.OrigColumns {
		if !survivors[o.Name] {
			stmts = append(stmts, fmt.Sprintf("ALTER TABLE %s DROP COLUMN %s;", t, quote(o.Name, req.Mysql)))
		}
	}
	if len(stmts) == 0 {
		return "", errors.New("未检测到变更")
	}
	return strings.Join(stmts, "\n"), nil
}

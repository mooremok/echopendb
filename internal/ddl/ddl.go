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
	FK       *FKSpec  `json:"fk"` // 单列外键引用；nil = 不建外键
	Orig     *OrigCol `json:"orig"`
}

// FKSpec 设计器里的单列外键：本列引用 RefTable 表的 RefColumn 列
type FKSpec struct {
	RefTable  string `json:"refTable"`
	RefColumn string `json:"refColumn"`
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

func (c ColSpec) def(mysql bool, pkNotNull bool) string {
	var b strings.Builder
	fmt.Fprintf(&b, "%s %s", quote(c.Name, mysql), strings.TrimSpace(c.Type))
	if !c.Nullable || pkNotNull {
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

// typeBase 取类型主体：丢掉修饰与参数（"int unsigned" / "DECIMAL(10,2)" → int / decimal）
func typeBase(t string) string {
	s := strings.ToLower(strings.TrimSpace(t))
	if i := strings.IndexAny(s, " (,"); i >= 0 {
		s = s[:i]
	}
	return s
}

var intBases = map[string]bool{
	"tinyint": true, "smallint": true, "mediumint": true,
	"int": true, "integer": true, "bigint": true,
}

// MySQL 不允许做主键的类型（TEXT/BLOB/JSON 系；geometry 罕见不单列）
var noKeyBases = map[string]bool{
	"tinytext": true, "text": true, "mediumtext": true, "longtext": true,
	"tinyblob": true, "blob": true, "mediumblob": true, "longblob": true,
	"json": true,
}

// validate 校验单列。规则与两端方言对齐：自增限整数且必须挂主键（设计器里唯一可用的键）；
// MySQL TEXT/BLOB/JSON 不能做主键；外键必须同时给出引用表和引用列
func validate(req Request, c ColSpec, seen map[string]bool, autoSeen string) error {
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
	base := typeBase(c.Type)
	if c.Auto {
		if !req.Mysql {
			return fmt.Errorf("列 %s：SQLite 的自增由 INTEGER PRIMARY KEY 隐式提供，不能勾选自增", c.Name)
		}
		if !intBases[base] {
			return fmt.Errorf("列 %s：自增只能用于整数类型（TINYINT/SMALLINT/MEDIUMINT/INT/BIGINT）", c.Name)
		}
		if !c.PK {
			return fmt.Errorf("列 %s：自增列必须同时勾选主键", c.Name)
		}
		if autoSeen != "" {
			return fmt.Errorf("一张表只能有一个自增列（%s、%s 都勾了自增）", autoSeen, c.Name)
		}
	}
	if c.PK && req.Mysql && noKeyBases[base] {
		return fmt.Errorf("列 %s：MySQL 的 TEXT/BLOB/JSON 类型不能做主键", c.Name)
	}
	if c.FK != nil {
		if strings.TrimSpace(c.FK.RefTable) == "" || strings.TrimSpace(c.FK.RefColumn) == "" {
			return fmt.Errorf("列 %s：外键要同时选择引用表和引用列（只清一边请把两边都清掉）", c.Name)
		}
		if req.Alter && !req.Mysql {
			return fmt.Errorf("列 %s：SQLite 不支持改表添加外键，请在建表时定义", c.Name)
		}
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
	autoSeen := ""
	var defs []string
	var pks []string
	var fks []string
	for _, c := range req.Columns {
		if err := validate(req, c, seen, autoSeen); err != nil {
			return "", err
		}
		if c.Auto {
			autoSeen = c.Name
		}
		if c.PK {
			pks = append(pks, quote(c.Name, req.Mysql))
		}
		// 建表时主键强制非空（改表 diff 不走这里，orig 快照没有主键信息）
		defs = append(defs, "  "+c.def(req.Mysql, c.PK))
		if c.FK != nil {
			fks = append(fks, fmt.Sprintf("  FOREIGN KEY (%s) REFERENCES %s (%s)",
				quote(c.Name, req.Mysql), quote(c.FK.RefTable, req.Mysql), quote(c.FK.RefColumn, req.Mysql)))
		}
	}
	if len(pks) > 0 {
		defs = append(defs, "  PRIMARY KEY ("+strings.Join(pks, ", ")+")")
	}
	defs = append(defs, fks...)
	tail := ""
	if req.Mysql && strings.TrimSpace(req.Comment) != "" {
		tail = fmt.Sprintf(" COMMENT='%s'", escComment(req.Comment))
	}
	return fmt.Sprintf("CREATE TABLE %s (\n%s\n)%s;", quote(req.Table, req.Mysql), strings.Join(defs, ",\n"), tail), nil
}

func buildAlter(req Request) (string, error) {
	t := quote(req.Table, req.Mysql)
	seen := map[string]bool{}
	autoSeen := ""
	survivors := map[string]bool{}
	var stmts []string
	var fkStmts []string
	for _, c := range req.Columns {
		if err := validate(req, c, seen, autoSeen); err != nil {
			return "", err
		}
		if c.Auto {
			autoSeen = c.Name
		}
		if c.Orig != nil {
			survivors[c.Orig.Name] = true
		}
		switch {
		case c.Orig == nil:
			stmts = append(stmts, fmt.Sprintf("ALTER TABLE %s ADD COLUMN %s;", t, c.def(req.Mysql, false)))
		case c.Orig.Name != c.Name:
			if req.Mysql {
				stmts = append(stmts, fmt.Sprintf("ALTER TABLE %s CHANGE COLUMN %s %s;", t, quote(c.Orig.Name, true), c.def(true, false)))
			} else {
				stmts = append(stmts, fmt.Sprintf("ALTER TABLE %s RENAME COLUMN %s TO %s;", t, quote(c.Orig.Name, false), quote(c.Name, false)))
			}
		case norm(c.def(req.Mysql, false)) != norm((ColSpec{
			Name: c.Orig.Name, Type: c.Orig.Type, Nullable: c.Orig.Nullable,
			Default: c.Orig.Default, Comment: c.Orig.Comment, Auto: c.Orig.Auto,
		}).def(req.Mysql, false)):
			if !req.Mysql {
				return "", fmt.Errorf("SQLite 不支持修改列属性（列 %s），仅支持新增/删除列、修改列名", c.Name)
			}
			stmts = append(stmts, fmt.Sprintf("ALTER TABLE %s MODIFY COLUMN %s;", t, c.def(req.Mysql, false)))
		}
		// 新增/已有列上补建外键（引用列必须已存在，ADD FOREIGN KEY 放在 ADD COLUMN 之后）
		if c.FK != nil {
			fkStmts = append(fkStmts, fmt.Sprintf("ALTER TABLE %s ADD FOREIGN KEY (%s) REFERENCES %s (%s);",
				t, quote(c.Name, req.Mysql), quote(c.FK.RefTable, req.Mysql), quote(c.FK.RefColumn, req.Mysql)))
		}
	}
	stmts = append(stmts, fkStmts...)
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

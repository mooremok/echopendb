package ddl

import "testing"

func TestBuildDbUser(t *testing.T) {
	cases := []struct {
		name string
		req  DbUserRequest
		want string
	}{
		{
			name: "只建库",
			req:  DbUserRequest{CreateDb: true, Database: "app"},
			want: "CREATE DATABASE `app`;",
		},
		{
			name: "建库带字符集排序规则",
			req:  DbUserRequest{CreateDb: true, Database: "app", Charset: "utf8mb4", Collation: "utf8mb4_general_ci"},
			want: "CREATE DATABASE `app` CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;",
		},
		{
			name: "完整三段读写默认主机",
			req: DbUserRequest{
				CreateDb: true, Database: "app", Charset: "utf8mb4", Collation: "utf8mb4_general_ci",
				User: "dev", Password: "p@ss", PrivMode: "readwrite",
			},
			want: "CREATE DATABASE `app` CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;\n" +
				"CREATE USER 'dev'@'%' IDENTIFIED BY 'p@ss';\n" +
				"GRANT SELECT, INSERT, UPDATE, DELETE ON `app`.* TO 'dev'@'%';",
		},
		{
			name: "只读模板指定主机",
			req:  DbUserRequest{CreateDb: true, Database: "app", User: "dev", Host: "10.0.0.%", Password: "x", PrivMode: "readonly"},
			want: "CREATE DATABASE `app`;\n" +
				"CREATE USER 'dev'@'10.0.0.%' IDENTIFIED BY 'x';\n" +
				"GRANT SELECT ON `app`.* TO 'dev'@'10.0.0.%';",
		},
		{
			name: "自定义权限指定表",
			req: DbUserRequest{
				CreateDb: true, Database: "app", User: "dev", Password: "x", PrivMode: "custom",
				CustomPrivs: []string{"ALTER", "DROP"}, Table: "t1",
			},
			want: "CREATE DATABASE `app`;\n" +
				"CREATE USER 'dev'@'%' IDENTIFIED BY 'x';\n" +
				"GRANT ALTER, DROP ON `app`.`t1` TO 'dev'@'%';",
		},
		{
			name: "库名反引号与密码引号分号转义",
			req:  DbUserRequest{CreateDb: true, Database: "a`b", User: "u's", Password: "p';\\x", PrivMode: "readonly"},
			want: "CREATE DATABASE `a``b`;\n" +
				"CREATE USER 'u''s'@'%' IDENTIFIED BY 'p'';\\\\x';\n" +
				"GRANT SELECT ON `a``b`.* TO 'u''s'@'%';",
		},
		{
			name: "已有库只建用户整库授权",
			req:  DbUserRequest{Database: "app", User: "dev", Password: "x", PrivMode: "readwrite"},
			want: "CREATE USER 'dev'@'%' IDENTIFIED BY 'x';\n" +
				"GRANT SELECT, INSERT, UPDATE, DELETE ON `app`.* TO 'dev'@'%';",
		},
		{
			name: "已有库指定表授权",
			req:  DbUserRequest{Database: "app", User: "dev", Password: "x", PrivMode: "readonly", Table: "t1"},
			want: "CREATE USER 'dev'@'%' IDENTIFIED BY 'x';\n" +
				"GRANT SELECT ON `app`.`t1` TO 'dev'@'%';",
		},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got, err := BuildDbUser(c.req)
			if err != nil {
				t.Fatalf("BuildDbUser 报错: %v", err)
			}
			if got != c.want {
				t.Fatalf("生成不符:\n got  %q\n want %q", got, c.want)
			}
		})
	}
}

func TestBuildDbUserErrors(t *testing.T) {
	cases := []struct {
		name string
		req  DbUserRequest
	}{
		{"库名为空", DbUserRequest{}},
		{"填用户未填密码", DbUserRequest{Database: "app", User: "dev", PrivMode: "readonly"}},
		{"自定义权限为空", DbUserRequest{Database: "app", User: "dev", Password: "x", PrivMode: "custom"}},
		{"权限模板非法", DbUserRequest{CreateDb: true, Database: "app", User: "dev", Password: "x", PrivMode: "all"}},
		{"字符集带空格", DbUserRequest{CreateDb: true, Database: "app", Charset: "utf8 mb4"}},
		{"已有库未填用户", DbUserRequest{Database: "app"}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if _, err := BuildDbUser(c.req); err == nil {
				t.Fatalf("应报错，实际生成成功: %+v", c.req)
			}
		})
	}
}

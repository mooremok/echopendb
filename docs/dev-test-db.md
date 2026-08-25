# 开发测试数据库

开发过程中用于验证功能的远程 MySQL 实例。本地不需要安装 MySQL：MySQL 功能连这个远程库验证，SQLite 功能用本地临时文件验证即可。

## 连接信息

**凭据不写在本文档**（开源仓库不落任何明文凭据）：连接信息见本地文件 `docs/dev-test-db.local.md`（在 `.gitignore` 中，不入库）。`git clone` 后首次使用，从团队渠道获取连接信息写入该文件即可。

远程 MySQL 集成测试（`internal/datasource/store_test.go`）由 `ECHOPENDB_TEST_MYSQL_HOST / _PORT / _USER / _PASSWORD / _DB` 环境变量驱动，未设置时自动跳过。

## 验证记录（2026-08-24）

使用 go-sql-driver/mysql 实际连接验证通过：

- 连接：成功
- 服务端版本：MySQL 8.0.46（Ubuntu 24.04）
- 当前账号：`echopen_test@%`
- 权限（SHOW GRANTS）：
  - `GRANT USAGE ON *.* TO echopen_test@%`（无任何全局权限）
  - `GRANT ALL PRIVILEGES ON echopen_test_db.* TO echopen_test@%`
- 库内现有表：0 张（空库）

## 演示数据（2026-08-24 追加）

为对象树 / SQL 工作台等 UI 功能验证，在库内预置了一组演示对象（幂等，可重复执行）：

- `demo_customer`：客户表，含注释列，3 行数据
- `demo_order`：订单表（DECIMAL 金额），4 行数据；2026-08-25 补充真实外键 `fk_demo_order_customer`（`customer_id → demo_customer.id`），供外键识别与关联跳转功能验证
- `demo_order_v`：视图，订单 join 客户名

## 权限范围与测试注意事项

- 该账号**只对 `echopen_test_db` 这一个库有全部权限**，不能建新库、不能建用户、不能授权。
- 因此功能清单中的 M7「一键建库 + 建用户 + 授权表单」无法用该账号做完整流程测试，只能用它验证「连接账号权限不足时给出明确报错」这条路径。要完整测试 M7，需要一个具备 CREATE / GRANT 权限的管理账号。
- M1～M6（数据源管理、对象树、表管理、SQL 工作台、AI 协助）的 MySQL 相关功能均可在此库上验证。

## 其他约定

- 这是共享测试库，不要存放重要或敏感数据。
- 正式场景下用户数据源密码由应用加密存储（见功能清单 M1）。
- 该实例不可用或信息变更时，更新本地 `dev-test-db.local.md` 并同步团队。

import {
    AddAiProviderModel,
    AiChat,
    AiStop,
    BuildDataChanges,
    BuildDbUser,
    BuildTableDDL,
    ConfirmClose,
    DeleteDataSource,
    DeleteAiProviderModel,
    DeleteSkill,
    DeleteSqlFav,
    ExecuteSQL,
    GetAiChatState,
    GetAiConfig,
    GetTableDDL,
    GetTableInfo,
    GetWorkbenchState,
    ListCollations,
    ListColumns,
    ListDataSources,
    ListDatabases,
    ListSkills,
    ListSqlFavs,
    ListTableColumns,
    ListTables,
    ParseSqlRefs,
    PickSQLiteFile,
    RewriteSqlRefs,
    SaveAiChatState,
    SaveAiProvider,
    SaveDataSource,
    SaveSkill,
    SaveSqlFav,
    SaveWorkbenchState,
    TestAiProvider,
    TestDataSource,
    UseAiProvider,
    WriteClientLog,
} from '../wailsjs/go/main/App'
import {ai, datasource, ddl, meta, sqlfav, sqlrun} from '../wailsjs/go/models'

export type DataSource = datasource.DataSource
export type TableInfo = meta.TableInfo
export type ColumnInfo = meta.ColumnInfo
export type IndexInfo = meta.IndexInfo
export type ForeignKey = meta.ForeignKey
export type TableDetail = meta.TableDetail
export type CollationInfo = meta.CollationInfo
export type StmtResult = sqlrun.StmtResult
export type AiConfig = ai.AiConfig
export type ProviderInfo = ai.ProviderInfo
export const AiSkill = ai.Skill
export type AiSkill = ai.Skill
export const SqlFav = sqlfav.Fav
export type SqlFav = sqlfav.Fav
export type SqlRefs = sqlfav.Refs
export {datasource, meta, ddl, ai, sqlfav}
export {EventsOn, WindowMinimise, WindowToggleMaximise, Quit, WindowIsMaximised, BrowserOpenURL} from '../wailsjs/runtime'

// wails 桥接把 Go 错误拒绝为 Error 对象或字符串，统一取纯文本，避免「Error:」前缀
export function errMsg(e: unknown): string {
    return e instanceof Error ? e.message : String(e)
}

// 前端日志落盘（%APPDATA%/echopendb/client.log）。
// 浏览器直开时没有 wails 桥会抛错，这里捕获丢弃——日志写不进去时不能再抛，否则会递归。
export async function writeClientLog(msg: string): Promise<void> {
    try {
        await WriteClientLog(msg)
    } catch {
        // 日志系统自身失败只能放弃
    }
}

export const api = {
    listDataSources: ListDataSources,
    saveDataSource: SaveDataSource,
    deleteDataSource: DeleteDataSource,
    testDataSource: TestDataSource,
    pickSQLiteFile: PickSQLiteFile,
    listDatabases: ListDatabases,
    listTables: ListTables,
    listTableColumns: ListTableColumns,
    listColumns: ListColumns,
    executeSQL: ExecuteSQL,
    getTableInfo: GetTableInfo,
    buildTableDDL: BuildTableDDL,
    buildDataChanges: BuildDataChanges,
    buildDbUser: BuildDbUser,
    listCollations: ListCollations,
    getAiConfig: GetAiConfig,
    saveAiProvider: SaveAiProvider,
    useAiProvider: UseAiProvider,
    testAiProvider: TestAiProvider,
    addAiProviderModel: AddAiProviderModel,
    deleteAiProviderModel: DeleteAiProviderModel,
    getAiChatState: GetAiChatState,
    saveAiChatState: SaveAiChatState,
    listSkills: ListSkills,
    saveSkill: SaveSkill,
    deleteSkill: DeleteSkill,
    listSqlFavs: ListSqlFavs,
    saveSqlFav: SaveSqlFav,
    deleteSqlFav: DeleteSqlFav,
    parseSqlRefs: ParseSqlRefs,
    rewriteSqlRefs: RewriteSqlRefs,
    getWorkbenchState: GetWorkbenchState,
    saveWorkbenchState: SaveWorkbenchState,
    getTableDDL: GetTableDDL,
    aiChat: AiChat,
    aiStop: AiStop,
    confirmClose: ConfirmClose,
}

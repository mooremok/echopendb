package main

import (
	"context"
	"embed"

	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
	"github.com/wailsapp/wails/v2/pkg/runtime"
)

//go:embed all:frontend/dist
var assets embed.FS

func main() {
	app := NewApp()

	err := wails.Run(&options.App{
		Title:     "EchoOpenDB",
		Width:     1440,
		Height:    900,
		MinWidth:  1024,
		MinHeight: 680,
		AssetServer: &assetserver.Options{
			Assets: assets,
		},
		// 无边框 + 前端自定义标题栏：颜色跟随主题切换，关闭走确认弹窗。
		// ponytail: macOS 上无边框会藏掉原生红绿灯按钮，跨平台发布前需按平台条件恢复原生标题栏
		Frameless: true,
		// 窗口底色 = 默认暗色主题的画布色 #111010，避免启动/缩放时闪白
		BackgroundColour: &options.RGBA{R: 17, G: 16, B: 15, A: 1},
		// 关闭前置拦截：除非用户已在确认弹窗里选择退出，否则推 app:close-request 给前端弹窗
		OnBeforeClose: func(ctx context.Context) (prevent bool) {
			if app.closing.Load() {
				return false
			}
			runtime.EventsEmit(ctx, "app:close-request")
			return true
		},
		OnStartup: app.startup,
		Bind: []interface{}{
			app,
		},
	})

	if err != nil {
		println("Error:", err.Error())
	}
}

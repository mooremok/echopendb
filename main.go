package main

import (
	"embed"
	"os"

	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
)

//go:embed all:frontend/dist
var assets embed.FS

func main() {
	// 无感滚动：WebView2 加载器创建环境前读取此变量。OverlayScrollbar 是 Chromium
	// 通用的覆盖式滚动条（平时隐形、滚动时浮现、不占布局宽度）；msOverlayScrollbarWinStyle*
	// 是 Edge 的 Fluent 样式，仅 Win11 生效。运行时不认识的 flag 会被直接忽略，无害。
	extra := "--enable-features=OverlayScrollbar,msOverlayScrollbarWinStyle,msOverlayScrollbarWinStyleFluent"
	if v := os.Getenv("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"); v != "" {
		extra = v + " " + extra
	}
	os.Setenv("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", extra)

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
		BackgroundColour: &options.RGBA{R: 255, G: 255, B: 255, A: 1},
		OnStartup:        app.startup,
		Bind: []interface{}{
			app,
		},
	})

	if err != nil {
		println("Error:", err.Error())
	}
}

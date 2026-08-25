// 应用图标生成器：读 frontend/public/echopendb-logo.svg，裁出图形区（viewBox 10,10,120,120）
// 光栅化为 1024x1024 PNG（build/appicon.png，任务栏/exe 图标）。logo 改版后重跑即可。
//
// 用法（在 build/icongen 目录下）：
//
//	go run . ../../frontend/public/echopendb-logo.svg ../../build/appicon.png
//
// 独立嵌套模块，依赖不进主工程；oksvg 不支持 rect 的 rx，logo 源文件里圆角方块已用等价 path。
package main

import (
	"fmt"
	"image"
	"image/color"
	"image/png"
	"os"

	"github.com/srwiley/oksvg"
	"github.com/srwiley/rasterx"
)

const size = 1024

func main() {
	if len(os.Args) != 3 {
		panic("用法: go run . <logo.svg> <输出.png>")
	}
	f, err := os.Open(os.Args[1])
	if err != nil {
		panic(err)
	}
	defer f.Close()
	icon, err := oksvg.ReadIconStream(f)
	if err != nil {
		panic(err)
	}
	// 只取图形部分：完整 lockup（viewBox 480x140）映射到放大平移后的目标矩形，
	// 使其左上 10,10 起的 120x120 图形区恰好铺满输出画布（等比缩放，无拉伸）
	const cropX, cropY, crop = 10, 10, 120.0
	vb := icon.ViewBox
	s := float64(size) / crop
	icon.SetTarget(-cropX*s, -cropY*s, vb.W*s, vb.H*s)
	img := image.NewRGBA(image.Rect(0, 0, size, size))
	dasher := rasterx.NewDasher(size, size, rasterx.NewScannerGV(size, size, img, img.Bounds()))
	icon.Draw(dasher, 1.0)

	// 自检：圆角外四角透明；方块中部空隙是强调色 #5B7CF5；数据库圆柱顶盖接近纯白
	transparentCorners := color.RGBAModel.Convert(img.At(2, 2)).(color.RGBA).A == 0 &&
		color.RGBAModel.Convert(img.At(size-3, 2)).(color.RGBA).A == 0 &&
		color.RGBAModel.Convert(img.At(2, size-3)).(color.RGBA).A == 0 &&
		color.RGBAModel.Convert(img.At(size-3, size-3)).(color.RGBA).A == 0
	c := color.RGBAModel.Convert(img.At(size/2, size/2)).(color.RGBA)
	midAccent := c.R == 0x5B && c.G == 0x7C && c.B == 0xF5 && c.A == 0xFF
	w := color.RGBAModel.Convert(img.At(290, 290)).(color.RGBA)
	whiteTop := w.R > 240 && w.G > 240 && w.B > 240
	if !transparentCorners || !midAccent || !whiteTop {
		panic(fmt.Sprintf("自检失败: corners=%v mid=%v cylTop=%v", transparentCorners, c, w))
	}

	out, err := os.Create(os.Args[2])
	if err != nil {
		panic(err)
	}
	defer out.Close()
	if err := png.Encode(out, img); err != nil {
		panic(err)
	}
	fmt.Println("appicon 生成并通过像素自检:", os.Args[2])
}

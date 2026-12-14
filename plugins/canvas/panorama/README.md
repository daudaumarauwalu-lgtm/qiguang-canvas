# 3D 全景节点插件

Infinite Canvas 画布节点插件：查看360°等距柱状全景图，可拖拽旋转，也可读取上游图片。three.js 0.180.0由锁文件固定并随插件打包，打开查看器不请求外部CDN。

## 构建

在仓库根目录执行，先安装SDK，再安装插件；两者各自使用已提交的npm锁，不修改前端的Bun锁。

```sh
npm --prefix plugins/canvas/sdk ci
npm --prefix plugins/canvas/panorama ci
npm --prefix plugins/canvas/sdk run typecheck
npm --prefix plugins/canvas/panorama run typecheck
npm --prefix plugins/canvas/panorama test
npm --prefix plugins/canvas/panorama run build
```

构建生成 dist/panorama.js，并同步到 web/public/plugins。该目录包含panorama.js、index.json、three.LICENSE.txt和panorama.manifest.json；清单记录前三个文件的字节数和SHA256。开发监听使用插件目录的npm run dev。已有旧依赖目录缺three时，先执行上述npm ci，不能用旧依赖检查代替锁文件验收。

Docker在独立插件阶段执行冻结安装和构建，再把产物交给Vite。Git和Docker输入均排除本机编译输出；正式来源是已提交的SDK、插件与锁文件。

## 安装

随本应用交付时，新用户默认可用全景节点，不依赖已经隐藏的顶部插件管理入口；已有开关设置继续保留，其他插件不自动启用。在画布添加菜单选择3D全景后，可上传2:1图片，或连接上游图片节点。生成面板沿用宿主流程，打包与查看验收不会自动发起付费生成。

插件契约见 `plugins/canvas/README.md`。

const fs = require("node:fs");
const path = require("node:path");

module.exports = {
    appId: "com.qiguang.infinitecanvas.desktop",
    productName: "栖光画境",
    asar: true,
    asarUnpack: [
        "node_modules/@ffmpeg-installer/**/*",
    ],
    electronLanguages: ["zh-CN", "en-US"],
    directories: {
        output: "release",
    },
    files: [
        "electron/**/*",
        "VERSION",
        "CHANGELOG.md",
        "LICENSE",
        "!electron/builder-config.cjs",
        "!electron/assets/icon.ico",
        "!web/**/*",
    ],
    extraResources: [
        {
            from: "web/dist",
            to: "web-dist",
        },
        {
            from: "config",
            to: "config",
        },
        {
            from: "examples",
            to: "examples",
        },
        {
            from: "scripts",
            to: "scripts",
        },
        {
            from: "skills",
            to: "skills",
        },
    ],
    win: {
        signAndEditExecutable: false,
        icon: "electron/assets/icon.ico",
        target: [
            { target: "nsis", arch: ["x64"] },
            { target: "zip", arch: ["x64"] },
        ],
        artifactName: "${productName}-${version}-win-${arch}.${ext}",
    },
    nsis: {
        oneClick: false,
        perMachine: false,
        allowToChangeInstallationDirectory: true,
        createDesktopShortcut: true,
        createStartMenuShortcut: true,
        shortcutName: "栖光画境",
        uninstallDisplayName: "栖光画境",
        installerIcon: "electron/assets/icon.ico",
        uninstallerIcon: "electron/assets/icon.ico",
        installerHeaderIcon: "electron/assets/icon.ico",
    },
    async afterPack(context) {
        if (context.electronPlatformName !== "win32") return;

        const exeName = `${context.packager.appInfo.productFilename}.exe`;
        const exePath = path.join(context.appOutDir, exeName);
        const iconPath = path.resolve(__dirname, "assets", "icon.ico");
        if (!fs.existsSync(exePath) || !fs.existsSync(iconPath)) return;

        const ResEdit = require("resedit");
        const exe = ResEdit.NtExecutable.from(fs.readFileSync(exePath));
        const res = ResEdit.NtExecutableResource.from(exe);
        const iconFile = ResEdit.Data.IconFile.from(fs.readFileSync(iconPath));

        const iconGroups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
        const primaryGroup = iconGroups[0];
        const iconGroupId = primaryGroup ? primaryGroup.id : 1;
        const iconLang = primaryGroup ? primaryGroup.lang : 1033;

        ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
            res.entries,
            iconGroupId,
            iconLang,
            iconFile.icons.map((item) => item.data),
        );

        const versionInfos = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
        if (versionInfos.length === 1) {
            const versionInfo = versionInfos[0];
            const languages = versionInfo.getAllLanguagesForStringValues();
            if (languages.length >= 1) {
                const productName = context.packager.appInfo.productName;
                for (const lang of languages) {
                    versionInfo.setStringValues(lang, {
                        ProductName: productName,
                        FileDescription: productName,
                        InternalName: context.packager.appInfo.productFilename,
                        OriginalFilename: exeName,
                    });
                }
                versionInfo.outputToResourceEntries(res.entries);
            }
        }

        res.outputResource(exe);
        fs.writeFileSync(exePath, Buffer.from(exe.generate()));
    },
};

module.exports = {
    appId: "com.qiguang.infinitecanvas.desktop",
    productName: "栖光画境",
    asar: true,
    directories: {
        output: "release",
    },
    files: [
        "electron/**/*",
        "VERSION",
        "CHANGELOG.md",
        "LICENSE",
        "!electron/builder-config.cjs",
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
    },
};

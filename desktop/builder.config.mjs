// electron-builder's settings for the desktop app. It wraps desktop/build/app (laid out by desktop/stage.mjs) and puts
// desktop/build/resources beside it; the installers land in desktop/dist.
// Nothing is signed with a certificate: whether to buy them is the owner's decision (docs/desktop.md). The Mac app is
// signed "ad hoc", which Apple Silicon needs to run a program at all.
export default {
  appId: 'app.pokecal.tracker',
  productName: 'PokéCal Tracker',
  electronVersion: '45.8.2',
  // The readers are started as scripts by path (track.mjs, live.mjs, parse.mjs), and ONNX Runtime loads a native library.
  asar: false,
  npmRebuild: false,
  files: ['**/*'],
  directories: { output: '../../dist' },
  extraResources: [{ from: '../resources', to: '.' }],
  artifactName: 'PokeCal-Tracker-${version}-${os}-${arch}.${ext}',
  mac: {
    target: [{ target: 'dmg', arch: 'arm64' }],
    category: 'public.app-category.utilities',
    identity: '-',
    hardenedRuntime: false,
    extendInfo: {
      // Electron starts a helper program only when its path on disk is, byte for byte, the one it builds from this name.
      // electron-builder writes the helpers' file names with the é as two characters (NFD, which codesign asks for) and
      // this name with one: the app then ended with SIGTRAP as it started its first helper.
      CFBundleName: 'PokéCal Tracker'.normalize('NFD'),
      NSCameraUsageDescription: 'PokéCal Tracker reads the game from a capture device you pick (OBS Virtual Camera, a capture card).',
    },
  },
  win: { target: [{ target: 'nsis', arch: 'x64' }] },
  nsis: { oneClick: true, perMachine: false },
  linux: { target: 'dir' },
};

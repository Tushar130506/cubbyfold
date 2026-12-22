// Leaves out Chromium parts this app never uses: the WebGPU shader compiler and the software Vulkan driver.
// The window has no 3D. This also keeps the installer under GitHub's 100 MiB file limit.
const { rmSync } = require('node:fs');
const { join } = require('node:path');
exports.default = async ({ appOutDir }) => {
  for (const file of ['dxcompiler.dll', 'vk_swiftshader.dll', 'vk_swiftshader_icd.json', 'vulkan-1.dll']) rmSync(join(appOutDir, file), { force: true });
};

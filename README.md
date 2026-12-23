# Z1 HDRI

**[Open Z1 HDRI in your browser](https://vaaleerkiin.github.io/z1-hdri/)**

Turn an exposure bracket from a Ricoh THETA Z1 into a 360° HDR lighting map. The app reads the two fisheye views straight from the DNG files, stitches the lenses and merges the exposures into a linear, 32-bit floating-point OpenEXR.

Photos stay on your device. The page runs the image processing in a Web Worker and needs no account, installer or upload.

## Make your first panorama

1. Open the app in desktop Chrome or Edge. Drop a folder containing **2–32 original DNG exposures** shot from one camera position. For a batch, drop the parent folder with one bracket per subfolder.
2. The first panorama builds automatically. Scroll to zoom, drag to pan and double-click to switch between Fit and 1:1. Select **Seams** to inspect the stitch.
3. Switch between the numbered frames to check individual exposures. **Match EV** compensates for brightness differences in these reduced previews. **HDR** returns to the full merge.
4. Use **Preview EV** to inspect bright lights or shadows. To change the brightness saved to the file, use **EXR settings**. Turn off **Auto exposure** and leave **Output offset** at zero for a common reference across series.
5. Choose **Export EXR** for one map or **Export all** for a ZIP of separate maps. A compatible browser can also save a batch directly to a folder.

## Motion and noise

Both corrections start off. Enable **Deghost motion** to favour a reference exposure in moving regions. **Motion mask** shows those areas in orange. Flicker and moving shadows can also trigger the mask.

**Smart denoise** checks whether detail repeats across adjacent exposures. It protects that detail while matching nearby patches on the merged image. Try **Balanced** and use **Compare** at 1:1. For a manual noise estimate, click **Sample noise** and drag over a flat, still patch at least 24 × 24 panorama pixels in size. The sample tunes the filter for similar brightness levels in that series. **Use auto** clears it.

## Formats and limits

- **Input** requires camera-original, uncompressed 12-bit RGGB DNGs at 7296 × 3648 with the Ricoh lens calibration tables intact.
- **Output** is an uncompressed 2:1 latitude-longitude RGB OpenEXR in linear sRGB / Rec.709 primaries, D65. Values represent relative radiance and can exceed 1. The file has no alpha channel.
- **Memory** usage can reach several GB. The default 6720 × 3360 output is about 271 MB per file. Select a smaller size before importing if memory is limited. For batches over 3.9 GB, use folder export or split the batch.

## Build locally

With Node.js 24 installed, run the following from the repository root.

~~~sh
node web/build.mjs
node web/test.mjs
~~~

Open `Z1 HDRI.html` directly for offline use. The build also writes the same self-contained page to `web/dist/index.html`. GitHub Actions runs the build and synthetic tests on every push to `main` and deploys only `web/dist` to GitHub Pages.

import * as THREE from 'three/webgpu';

/**
 * Holds back drawing the scene until its shaders are compiled (see Preload). A pipeline compiled
 * on first draw is compiled synchronously, which stalls Chrome's GPU process, and with it every
 * frame on the page, loading screen included; compiled ahead with compileAsync, it doesn't.
 * `pass` is the post-processing pass the scene is drawn through (when there is one): pipelines
 * are only reused for the same kind of render target, so they must be compiled against its.
 */
export const renderGate = {
  open: false,
  pass: null as THREE.PassNode | null,
  post: null as THREE.RenderPipeline | null,
};

/**
 * Compile every shader `root` needs (the whole scene, or part of it in `scene`, whose lights it is
 * lit by) for the target it will really be drawn into, reporting progress (0-1). Mirrors
 * PassNode.compileAsync, which takes no progress callback.
 */
export async function compileScene(renderer: THREE.WebGPURenderer, root: THREE.Object3D, camera: THREE.Camera, onProgress?: (f: number) => void, scene?: THREE.Scene) {
  const progress = (e: ProgressEvent) => { if (e.total) onProgress?.(e.loaded / e.total); };
  const pass = renderGate.pass as (THREE.PassNode & { _mrt: THREE.MRTNode | null; options: { samples?: number } }) | null;
  if (!pass) return renderer.compileAsync(root, camera, scene ?? null, progress);
  const target = renderer.getRenderTarget(), mrt = renderer.getMRT();
  // Configured as PassNode's setup() and updateBefore() will, so the pipelines match its renders.
  pass.renderTarget.samples = pass.options.samples ?? renderer.samples;
  pass.renderTarget.texture.type = renderer.getOutputBufferType();
  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  pass.setSize(size.width, size.height);
  // While this yields, three.js leaves the renderer set to the pass's target; frames drawn in the
  // meantime (when compiling in the background) put their own back (see drawFrame).
  renderer.setRenderTarget(pass.renderTarget);
  renderer.setMRT(pass._mrt);
  try {
    await renderer.compileAsync(root, camera, scene ?? null, progress);
  } finally {
    renderer.setRenderTarget(target);
    renderer.setMRT(mrt);
  }
}

/**
 * Draw a frame (through the post-processing pipeline if there is one) into the canvas. A compile
 * running in the background (see compileScene) can leave the renderer set to the post-processing
 * pass's target between its steps; drawing the frame there would draw into the texture the frame
 * reads from. So draw with the renderer's own target, then put the compile's back for it.
 */
export function drawFrame(renderer: THREE.WebGPURenderer, scene: THREE.Scene, camera: THREE.Camera) {
  const target = renderer.getRenderTarget(), mrt = renderer.getMRT();
  renderer.setRenderTarget(null);
  renderer.setMRT(null);
  try {
    if (renderGate.post) renderGate.post.render();
    else renderer.render(scene, camera);
  } finally {
    renderer.setRenderTarget(target);
    renderer.setMRT(mrt);
  }
}

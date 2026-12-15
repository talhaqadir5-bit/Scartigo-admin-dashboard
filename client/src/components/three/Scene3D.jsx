import { Component, Suspense, lazy, memo } from 'react';

const Scenes = {
  login: lazy(() => import('./Scenes.jsx').then((m) => ({ default: m.LoginScene }))),
  hero: lazy(() => import('./Scenes.jsx').then((m) => ({ default: m.HeroScene }))),
  product: lazy(() => import('./Scenes.jsx').then((m) => ({ default: m.ProductPreview }))),
};

class Boundary extends Component {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <div className="scene-fallback" aria-hidden="true" /> : this.props.children; }
}

// Check for WebGL ONCE. Creating a test context on every render (e.g. each keystroke on the login form)
// used up the browser's limit of live WebGL contexts, and the browser then killed the real 3D scene.
let webglOk;
const webgl = () => {
  if (webglOk !== undefined) return webglOk;
  try {
    const gl = document.createElement('canvas').getContext('webgl2') || document.createElement('canvas').getContext('webgl');
    webglOk = !!gl;
    gl?.getExtension('WEBGL_lose_context')?.loseContext(); // free the test context straight away
  } catch { webglOk = false; }
  return webglOk;
};

/** Lazy-loaded, WebGL-safe wrapper. Falls back to a CSS glow if WebGL is unavailable. */
function Scene3D({ kind, className = '', ...props }) {
  const S = Scenes[kind];
  return (
    <div className={`scene ${className}`} aria-hidden="true">
      {webgl() ? (
        <Boundary><Suspense fallback={<div className="scene-fallback" />}><S {...props} /></Suspense></Boundary>
      ) : <div className="scene-fallback" />}
    </div>
  );
}
// Don't re-render the 3D scene when the parent re-renders for unrelated reasons (typing in a form).
export default memo(Scene3D, (a, b) => {
  const ka = Object.keys(a); const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.is(a[k], b[k]));
});

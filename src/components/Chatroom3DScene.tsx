import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { AiCoreState } from '../types/printdrop';

interface Chatroom3DSceneProps {
  aiState: AiCoreState;
  hasDocument: boolean;
  isPrinting: boolean;
}

function detectSoftwareGl(): boolean {
  try {
    const probeCanvas = document.createElement('canvas');
    const gl = probeCanvas.getContext('webgl2') || probeCanvas.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

function createRoundedCardShape(w: number, h: number, r: number): THREE.Shape {
  const s = new THREE.Shape();
  const hw = w / 2;
  const hh = h / 2;
  s.moveTo(-hw + r, -hh);
  s.lineTo(hw - r, -hh);
  s.quadraticCurveTo(hw, -hh, hw, -hh + r);
  s.lineTo(hw, hh - r);
  s.quadraticCurveTo(hw, hh, hw - r, hh);
  s.lineTo(-hw + r, hh);
  s.quadraticCurveTo(-hw, hh, -hw, hh - r);
  s.lineTo(-hw, -hh + r);
  s.quadraticCurveTo(-hw, -hh, -hw + r, -hh);
  return s;
}

function createDocCardTexture(accentHex: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 320;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 256, 320);

  ctx.fillStyle = accentHex;
  ctx.fillRect(24, 24, 208, 38);
  ctx.fillStyle = '#e2e8f0';
  ctx.fillRect(24, 86, 170, 12);
  ctx.fillRect(24, 114, 196, 10);
  ctx.fillRect(24, 138, 150, 10);
  ctx.fillRect(24, 174, 208, 72);
  ctx.fillStyle = accentHex;
  ctx.globalAlpha = 0.28;
  ctx.fillRect(42, 208, 32, 28);
  ctx.fillRect(92, 192, 32, 44);
  ctx.fillRect(142, 200, 32, 36);
  ctx.globalAlpha = 1;

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function Chatroom3DScene({ aiState, hasDocument, isPrinting }: Chatroom3DSceneProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [fallback, setFallback] = useState(false);
  const stateRef = useRef({ aiState, hasDocument, isPrinting });
  const pointerRef = useRef({ x: 0, y: 0 });

  useEffect(() => {
    stateRef.current = { aiState, hasDocument, isPrinting };
  }, [aiState, hasDocument, isPrinting]);

  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      const nx = (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
      const ny = (e.clientY / Math.max(1, window.innerHeight)) * 2 - 1;
      pointerRef.current = { x: nx, y: ny };
    };
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    return () => window.removeEventListener('pointermove', onPointerMove);
  }, []);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = detectSoftwareGl();
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        powerPreference: 'high-performance',
        alpha: true,
      });
    } catch {
      setFallback(true);
      return;
    }

    const width = Math.max(200, container.clientWidth);
    const height = Math.max(200, container.clientHeight);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height);
    container.appendChild(renderer.domElement);

    const onContextLost = (e: Event) => {
      e.preventDefault();
      setFallback(true);
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);

    const scene = new THREE.Scene();
    scene.fog = new THREE.Fog(0xedf2ff, 8, 22);

    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    const camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 40);
    camera.position.set(0, 0.4, 8.2);

    // Colorful soft studio lighting
    const hemi = new THREE.HemisphereLight(0xe0e7ff, 0xfdf2f8, 1.3);
    scene.add(hemi);

    const key = new THREE.DirectionalLight(0xffffff, 2.0);
    key.position.set(5, 6, 7);
    scene.add(key);

    const accentLeft = new THREE.DirectionalLight(0x38bdf8, 1.2);
    accentLeft.position.set(-6, 2, 3);
    scene.add(accentLeft);

    const accentRight = new THREE.DirectionalLight(0xc084fc, 1.2);
    accentRight.position.set(6, -2, 3);
    scene.add(accentRight);

    const disposables: Array<{ dispose: () => void }> = [];

    // Hero AI Chat Orb Cluster (offset softly left on desktop, centered on mobile)
    const orbGroup = new THREE.Group();
    orbGroup.position.set(0, 0.35, -1.2);
    scene.add(orbGroup);

    const coreGeo = new THREE.IcosahedronGeometry(0.95, 5);
    const coreMat = new THREE.MeshPhysicalMaterial({
      color: 0x4f46e5,
      emissive: 0x312e81,
      emissiveIntensity: 0.32,
      roughness: 0.14,
      metalness: 0.25,
      clearcoat: 1.0,
      clearcoatRoughness: 0.08,
    });
    const core = new THREE.Mesh(coreGeo, coreMat);
    orbGroup.add(core);

    const ringAGeo = new THREE.TorusGeometry(1.52, 0.055, 20, 80);
    const ringAMat = new THREE.MeshStandardMaterial({
      color: 0x06b6d4,
      emissive: 0x0891b2,
      emissiveIntensity: 0.38,
      metalness: 0.65,
      roughness: 0.2,
    });
    const ringA = new THREE.Mesh(ringAGeo, ringAMat);
    ringA.rotation.x = Math.PI * 0.38;
    orbGroup.add(ringA);

    const ringBGeo = new THREE.TorusGeometry(1.88, 0.038, 16, 80);
    const ringBMat = new THREE.MeshStandardMaterial({
      color: 0xa855f7,
      emissive: 0x9333ea,
      emissiveIntensity: 0.3,
      metalness: 0.6,
      roughness: 0.22,
    });
    const ringB = new THREE.Mesh(ringBGeo, ringBMat);
    ringB.rotation.y = Math.PI * 0.3;
    ringB.rotation.x = -Math.PI * 0.25;
    orbGroup.add(ringB);

    disposables.push(coreGeo, coreMat, ringAGeo, ringAMat, ringBGeo, ringBMat);

    // Floating colorful 3D Chat Bubbles & PDF Document Sheets around the room
    const bubbleShape = createRoundedCardShape(1.15, 0.56, 0.18);
    const bubbleGeo = new THREE.ExtrudeGeometry(bubbleShape, {
      depth: 0.08,
      bevelEnabled: true,
      bevelThickness: 0.04,
      bevelSize: 0.04,
      bevelSegments: 3,
    });
    bubbleGeo.center();

    const docGeo = new THREE.BoxGeometry(0.92, 1.18, 0.035);
    const texIndigo = createDocCardTexture('#4f46e5');
    const texCyan = createDocCardTexture('#0891b2');
    const texEmerald = createDocCardTexture('#10b981');
    disposables.push(bubbleGeo, docGeo, texIndigo, texCyan, texEmerald);

    const palette = [0x4f46e5, 0x06b6d4, 0xf43f5e, 0xf59e0b, 0x10b981, 0x8b5cf6];
    const floaters: Array<{
      mesh: THREE.Object3D;
      basePos: [number, number, number];
      speed: number;
      amp: number;
      rotSpeed: number;
      phase: number;
    }> = [];

    const bubblePlacements: Array<[number, number, number, number, number]> = [
      [-4.2, 2.0, -2.2, 0.15, 0.35],
      [4.1, 1.9, -2.4, -0.1, -0.35],
      [-3.9, -1.7, -1.6, -0.12, 0.25],
      [4.3, -1.5, -1.9, 0.12, -0.25],
      [-2.1, 2.6, -3.5, 0.2, 0.18],
      [2.5, -2.3, -3.1, -0.18, -0.22],
    ];

    bubblePlacements.forEach(([x, y, z, rx, ry], i) => {
      const mat = new THREE.MeshPhysicalMaterial({
        color: palette[i % palette.length],
        roughness: 0.28,
        metalness: 0.12,
        clearcoat: 0.7,
      });
      disposables.push(mat);
      const mesh = new THREE.Mesh(bubbleGeo, mat);
      mesh.position.set(x, y, z);
      mesh.rotation.set(rx, ry, 0);
      mesh.scale.setScalar(0.82 + (i % 3) * 0.12);
      scene.add(mesh);
      floaters.push({
        mesh,
        basePos: [x, y, z],
        speed: 0.9 + (i % 3) * 0.25,
        amp: 0.18 + (i % 2) * 0.08,
        rotSpeed: 0.15 * (i % 2 === 0 ? 1 : -1),
        phase: i * 1.15,
      });
    });

    const docConfigs: Array<{ pos: [number, number, number]; tex: THREE.CanvasTexture; rotZ: number }> = [
      { pos: [-2.85, 0.15, -1.2], tex: texIndigo, rotZ: -0.14 },
      { pos: [2.95, 0.25, -1.3], tex: texCyan, rotZ: 0.15 },
      { pos: [0.3, -2.2, -2.6], tex: texEmerald, rotZ: 0.08 },
    ];
    const docMeshes: THREE.Mesh[] = [];
    docConfigs.forEach((cfg, idx) => {
      const sideMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.5 });
      const frontMat = new THREE.MeshStandardMaterial({ map: cfg.tex, roughness: 0.35 });
      disposables.push(sideMat, frontMat);
      const mesh = new THREE.Mesh(docGeo, [sideMat, sideMat, sideMat, sideMat, frontMat, frontMat]);
      mesh.position.set(...cfg.pos);
      mesh.rotation.set(0.08, idx === 0 ? 0.35 : -0.32, cfg.rotZ);
      scene.add(mesh);
      docMeshes.push(mesh);
      floaters.push({
        mesh,
        basePos: cfg.pos,
        speed: 1.1 + idx * 0.2,
        amp: 0.22,
        rotSpeed: 0.12 * (idx % 2 === 0 ? 1 : -1),
        phase: idx * 2.1,
      });
    });

    // Small colorful ambient confetti spheres (InstancedMesh)
    const dotGeo = new THREE.SphereGeometry(0.11, 16, 16);
    const dotMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.25,
      metalness: 0.15,
    });
    const dotCount = 26;
    const dots = new THREE.InstancedMesh(dotGeo, dotMat, dotCount);
    const dummy = new THREE.Object3D();
    const tmpColor = new THREE.Color();
    for (let i = 0; i < dotCount; i++) {
      const angle = (i / dotCount) * Math.PI * 2;
      const radius = 3.2 + (i % 4) * 1.1;
      dummy.position.set(
        Math.cos(angle) * radius,
        Math.sin(i * 1.7) * 2.7,
        -2.5 - (i % 3) * 1.5
      );
      dummy.scale.setScalar(0.65 + (i % 3) * 0.38);
      dummy.updateMatrix();
      dots.setMatrixAt(i, dummy.matrix);
      tmpColor.setHex(palette[i % palette.length]);
      dots.setColorAt(i, tmpColor);
    }
    dots.instanceMatrix.needsUpdate = true;
    if (dots.instanceColor) dots.instanceColor.needsUpdate = true;
    dots.computeBoundingSphere();
    scene.add(dots);
    disposables.push(dotGeo, dotMat);

    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(160, entry.contentRect.width);
        const h = Math.max(160, entry.contentRect.height);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
      }
    });
    resizeObserver.observe(container);

    let frameId = 0;
    let disposed = false;
    const clock = new THREE.Clock();
    let elapsed = 0;
    const targetColor = new THREE.Color(0x4f46e5);

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync?.(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) {
          if (sync) gl.deleteSync(sync);
          return;
        }
        const st = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (st === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 8);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 8);
    }

    function tick() {
      if (disposed) return;
      const dt = Math.min(0.05, clock.getDelta());
      elapsed += dt;

      const { aiState: ai, hasDocument: hasDoc, isPrinting: printing } = stateRef.current;

      // Smooth pointer parallax camera
      const targetCamX = pointerRef.current.x * 0.65;
      const targetCamY = 0.4 - pointerRef.current.y * 0.4;
      camera.position.x = THREE.MathUtils.damp(camera.position.x, targetCamX, 3.2, dt);
      camera.position.y = THREE.MathUtils.damp(camera.position.y, targetCamY, 3.2, dt);
      camera.lookAt(0, 0.25, -1.2);

      // Reactive orb color & tempo
      let spin = 0.45;
      let pulse = 1.0;
      if (ai === 'listening') {
        targetColor.setHex(0x06b6d4);
        spin = 1.5;
        pulse = 1.06 + Math.sin(elapsed * 7) * 0.05;
      } else if (ai === 'thinking') {
        targetColor.setHex(0xf59e0b);
        spin = 2.4;
        pulse = 1.04 + Math.sin(elapsed * 5) * 0.04;
      } else if (ai === 'speaking' || printing) {
        targetColor.setHex(0x10b981);
        spin = 1.65;
        pulse = 1.03 + Math.abs(Math.sin(elapsed * 7.5)) * 0.08;
      } else if (ai === 'error') {
        targetColor.setHex(0xf43f5e);
        spin = 0.25;
      } else {
        targetColor.setHex(0x4f46e5);
      }

      coreMat.color.lerp(targetColor, 0.1);
      coreMat.emissive.lerp(targetColor, 0.1);
      core.scale.setScalar(THREE.MathUtils.damp(core.scale.x, pulse, 7, dt));
      core.rotation.y += dt * spin * 0.4;
      ringA.rotation.z += dt * spin;
      ringB.rotation.y -= dt * spin * 0.7;
      orbGroup.position.y = 0.35 + Math.sin(elapsed * 1.4) * 0.14;

      // Floating cards & chat bubbles
      for (const f of floaters) {
        f.mesh.position.y = f.basePos[1] + Math.sin(elapsed * f.speed + f.phase) * f.amp;
        f.mesh.rotation.y += dt * f.rotSpeed * 0.35;
      }

      // Emphasize floating doc cards slightly when user attaches a PDF
      docMeshes.forEach((dm) => {
        const s = hasDoc ? 1.1 : 0.94;
        dm.scale.setScalar(THREE.MathUtils.damp(dm.scale.x, s, 4, dt));
      });

      dots.rotation.y += dt * 0.06;

      renderer.render(scene, camera);

      if (isSoftwareGl) afterDraw(tick);
      else frameId = requestAnimationFrame(tick);
    }

    tick();

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      resizeObserver.disconnect();
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      for (const d of disposables) d.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  return (
    <div
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden"
      style={{
        background:
          'radial-gradient(circle at 15% 18%, rgba(99, 102, 241, 0.22), transparent 46%), radial-gradient(circle at 86% 20%, rgba(6, 182, 212, 0.22), transparent 44%), radial-gradient(circle at 52% 92%, rgba(236, 72, 153, 0.16), transparent 48%), linear-gradient(135deg, #eef2ff 0%, #f5f3ff 50%, #ecfeff 100%)',
      }}
    >
      {!fallback && <div ref={mountRef} className="h-full w-full opacity-90" />}
    </div>
  );
}

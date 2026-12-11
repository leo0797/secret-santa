export function initStars() {
  const container = document.getElementById('stars');
  if (!container) return;
  const fragment = document.createDocumentFragment();
  for (let i = 0; i < 70; i += 1) {
    const star = document.createElement('span');
    star.style.left = `${Math.random() * 100}%`;
    star.style.top = `${Math.random() * 100}%`;
    star.style.setProperty('--size', `${0.8 + Math.random() * 1.8}px`);
    star.style.setProperty('--dur', `${2.5 + Math.random() * 4}s`);
    star.style.setProperty('--delay', `${Math.random() * 5}s`);
    star.style.opacity = String(0.25 + Math.random() * 0.6);
    fragment.appendChild(star);
  }
  container.appendChild(fragment);
}

export function initSnow() {
  const canvas = document.getElementById('snow');
  if (!canvas) return;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduced) return;

  const context = canvas.getContext('2d');
  let width = 0;
  let height = 0;
  let dpr = 1;
  let flakes = [];

  const buildFlakes = () => {
    const count = Math.min(150, Math.round((width * height) / 14000));
    flakes = Array.from({ length: count }, () => ({
      x: Math.random() * width,
      y: Math.random() * height,
      radius: 0.7 + Math.random() * 2.2,
      speed: 0.25 + Math.random() * 0.9,
      drift: -0.35 + Math.random() * 0.7,
      wobble: Math.random() * Math.PI * 2,
      alpha: 0.25 + Math.random() * 0.6,
    }));
  };

  const resize = () => {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    buildFlakes();
  };

  resize();
  window.addEventListener('resize', resize);

  let last = performance.now();
  const frame = (now) => {
    const delta = Math.min(48, now - last);
    last = now;
    context.clearRect(0, 0, width, height);
    for (const flake of flakes) {
      flake.wobble += 0.012;
      flake.y += (flake.speed * delta) / 16;
      flake.x += ((flake.drift + Math.sin(flake.wobble) * 0.35) * delta) / 16;
      if (flake.y > height + 6) {
        flake.y = -6;
        flake.x = Math.random() * width;
      }
      if (flake.x < -6) flake.x = width + 6;
      if (flake.x > width + 6) flake.x = -6;
      context.beginPath();
      context.arc(flake.x, flake.y, flake.radius, 0, Math.PI * 2);
      context.fillStyle = `rgba(226, 238, 255, ${flake.alpha})`;
      context.fill();
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

export function burstConfetti(count = 120) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const canvas = document.getElementById('confetti');
  if (!canvas) return;
  const context = canvas.getContext('2d');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const width = window.innerWidth;
  const height = window.innerHeight;
  canvas.width = width * dpr;
  canvas.height = height * dpr;
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  context.setTransform(dpr, 0, 0, dpr, 0, 0);

  const colors = ['#f3d381', '#e8b84f', '#e05a5a', '#48d99b', '#7fb0ff', '#ffffff'];
  const particles = Array.from({ length: count }, () => ({
    x: width / 2 + (Math.random() - 0.5) * width * 0.4,
    y: height * 0.35 + (Math.random() - 0.5) * 60,
    vx: (Math.random() - 0.5) * 11,
    vy: -5 - Math.random() * 8,
    gravity: 0.22 + Math.random() * 0.12,
    size: 3 + Math.random() * 5,
    rotation: Math.random() * Math.PI,
    spin: (Math.random() - 0.5) * 0.25,
    color: colors[Math.floor(Math.random() * colors.length)],
    life: 1,
  }));

  let start = null;
  const tick = (now) => {
    if (start === null) start = now;
    const elapsed = now - start;
    context.clearRect(0, 0, width, height);

    for (const particle of particles) {
      particle.vy += particle.gravity;
      particle.vx *= 0.995;
      particle.x += particle.vx;
      particle.y += particle.vy;
      particle.rotation += particle.spin;
      particle.life = Math.max(0, 1 - elapsed / 2600);
      if (particle.y > height + 30) continue;

      context.save();
      context.translate(particle.x, particle.y);
      context.rotate(particle.rotation);
      context.globalAlpha = particle.life;
      context.fillStyle = particle.color;
      context.fillRect(-particle.size / 2, -particle.size / 2, particle.size, particle.size * 0.6);
      context.restore();
    }

    if (elapsed < 2800) {
      requestAnimationFrame(tick);
    } else {
      context.clearRect(0, 0, width, height);
    }
  };
  requestAnimationFrame(tick);
}

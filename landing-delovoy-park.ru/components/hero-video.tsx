"use client";

import { useEffect, useState } from "react";

type NetworkInformation = { saveData?: boolean; effectiveType?: string };

/** Видео — украшение поверх постера: телефону, экономии трафика и reduced-motion оно не нужно. */
export function canPlayHeroVideo(): boolean {
  const connection = (navigator as Navigator & { connection?: NetworkInformation }).connection;
  if (connection?.saveData || /2g|3g/.test(connection?.effectiveType ?? "")) return false;
  return (
    window.matchMedia("(min-width: 768px)").matches &&
    !window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * Фоновое видео первого экрана. `autoPlay` в разметке отменял `preload="none"`,
 * и файл качался на каждом устройстве, включая телефоны, где слой скрыт.
 * Теперь <video> появляется после загрузки страницы и только там, где его видно.
 */
export function HeroVideo() {
  const [enabled, setEnabled] = useState(false);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    if (!canPlayHeroVideo()) return;
    const enable = () => setEnabled(true);
    if (document.readyState === "complete") {
      const timer = setTimeout(enable, 0);
      return () => clearTimeout(timer);
    }
    window.addEventListener("load", enable, { once: true });
    return () => window.removeEventListener("load", enable);
  }, []);

  if (!enabled) return null;

  return (
    <video
      className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-700 ${playing ? "opacity-100" : "opacity-0"}`}
      autoPlay
      loop
      muted
      playsInline
      aria-hidden="true"
      tabIndex={-1}
      onPlaying={() => setPlaying(true)}
      onError={() => setEnabled(false)}
    >
      <source src="/media/hero.mp4" type="video/mp4" />
    </video>
  );
}

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Ширина контейнера в пикселях: графики рисуются в реальных px, без масштабирования текста через viewBox.
 * Callback ref — контейнер может появиться позже первого рендера (когда придут данные).
 */
export function useWidth<T extends HTMLElement>(fallback = 600) {
  const [width, setWidth] = useState(fallback);
  const observer = useRef<ResizeObserver | null>(null);

  const ref = useCallback((el: T | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => entry && setWidth(Math.max(240, Math.floor(entry.contentRect.width))));
    ro.observe(el);
    observer.current = ro;
  }, []);

  useEffect(() => () => observer.current?.disconnect(), []);
  return [ref, width] as const;
}

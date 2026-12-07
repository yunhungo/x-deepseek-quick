/**
 * @created 2026-12-07
 * @description 按动画帧批量提交流式文本并同步显示最终内容
 * @author yunhungo
 */
import { useLayoutEffect, useRef, useState } from 'react';

export function useDoubleBufferedText(text: string, streaming: boolean) {
  const [front, setFront] = useState(text);
  const back = useRef(text);
  const frame = useRef<number | undefined>(undefined);

  useLayoutEffect(() => {
    back.current = text;
    if (!streaming || !text) {
      if (frame.current !== undefined) cancelAnimationFrame(frame.current);
      frame.current = undefined;
      setFront(text);
    } else if (frame.current === undefined) {
      frame.current = requestAnimationFrame(() => {
        frame.current = undefined;
        setFront(back.current);
      });
    }
  }, [streaming, text]);

  useLayoutEffect(() => () => {
    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    frame.current = undefined;
  }, []);

  return streaming && text ? front : text;
}

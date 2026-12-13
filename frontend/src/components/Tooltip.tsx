import {
  cloneElement,
  isValidElement,
  useEffect,
  useId,
  useState,
  type FocusEvent,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';

interface TriggerProps {
  onMouseEnter?: (e: MouseEvent<Element>) => void;
  onMouseLeave?: (e: MouseEvent<Element>) => void;
  onFocus?: (e: FocusEvent<Element>) => void;
  onBlur?: (e: FocusEvent<Element>) => void;
  'aria-describedby'?: string;
}

interface TooltipProps {
  content: ReactNode;
  /** One element (cell, button, bar…). It is not wrapped, so layout stays untouched. */
  children: ReactElement<TriggerProps>;
}

interface Position {
  x: number;
  y: number;
  below: boolean;
}

/** Half the max tooltip width, so it never spills off the viewport edges. */
const EDGE_GUARD = 140;

/**
 * Themed replacement for the native `title` tooltip.
 * Rendered in a portal on <body> so scroll containers (the monitor table) cannot clip it.
 * Shows on hover and keyboard focus; hides on leave, blur, scroll or resize.
 */
export function Tooltip({ content, children }: TooltipProps) {
  const id = useId();
  const [pos, setPos] = useState<Position | null>(null);
  const open = pos != null;

  useEffect(() => {
    if (!open) return;
    const hide = () => setPos(null);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    return () => {
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
    };
  }, [open]);

  if (!isValidElement(children)) return children;

  function show(el: Element) {
    const r = el.getBoundingClientRect();
    const below = r.top < 90; // not enough room above: flip under the element
    const x = Math.min(
      Math.max(r.left + r.width / 2, EDGE_GUARD),
      window.innerWidth - EDGE_GUARD
    );
    setPos({ x, y: below ? r.bottom + 8 : r.top - 8, below });
  }

  const own = children.props;
  const trigger = cloneElement(children, {
    'aria-describedby': open ? id : own['aria-describedby'],
    onMouseEnter: (e: MouseEvent<Element>) => {
      own.onMouseEnter?.(e);
      show(e.currentTarget);
    },
    onMouseLeave: (e: MouseEvent<Element>) => {
      own.onMouseLeave?.(e);
      setPos(null);
    },
    onFocus: (e: FocusEvent<Element>) => {
      own.onFocus?.(e);
      show(e.currentTarget);
    },
    onBlur: (e: FocusEvent<Element>) => {
      own.onBlur?.(e);
      setPos(null);
    },
  });

  return (
    <>
      {trigger}
      {pos &&
        createPortal(
          <div
            id={id}
            role="tooltip"
            className={`tip${pos.below ? ' tip-below' : ''}`}
            style={{ left: pos.x, top: pos.y }}
          >
            {content}
          </div>,
          document.body
        )}
    </>
  );
}

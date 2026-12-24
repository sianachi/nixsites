import { Icon, cn } from '@nix/ui';
import { LayoutGrid } from 'lucide-react';
import type { ReactNode } from 'react';
import { findViewKind } from './view-kinds';

/** Shared by saved views, setup and both layout pickers. Only the surrounding button carries a label. */
export function ViewIllustration({
  kind,
  small = false,
}: {
  readonly kind: string;
  readonly small?: boolean;
}): ReactNode {
  const tone =
    kind === 'calendar'
      ? 'from-series-4/15 text-series-4'
      : kind === 'sheet'
        ? 'from-series-3/15 text-series-3'
        : kind === 'timeline'
          ? 'from-series-2/15 text-series-2'
          : 'from-accent/15 text-accent-text';
  const illustration = drawing(kind);
  return (
    <span
      aria-hidden="true"
      className={cn(
        'grid w-full place-items-center',
        tone,
        small ? 'h-11' : 'h-20 bg-linear-to-br to-surface @lg/settings:h-24',
      )}
    >
      {illustration ? (
        <svg
          viewBox="0 0 116 76"
          className={cn('max-w-full', small ? 'h-11 w-16' : 'h-16 w-28 @lg/settings:h-20')}
          fill="currentColor"
        >
          {illustration}
        </svg>
      ) : (
        <Icon icon={findViewKind(kind)?.icon ?? LayoutGrid} size="lg" />
      )}
    </span>
  );
}

const series = ['fill-series-1', 'fill-series-2', 'fill-series-3'];
function drawing(kind: string): ReactNode {
  switch (kind) {
    case 'board':
      return series.map((tone, i) => (
        <g key={tone} transform={`translate(${String(5 + i * 36)} 7)`} className={tone}>
          <rect width="33" height="62" rx="5" opacity=".18" />
          <rect x="4" y="6" width="15" height="4" rx="2" />
          {(i === 1 ? [14] : [14, 37]).map((y) => (
            <g key={y} transform={`translate(3 ${String(y)})`}>
              <rect width="27" height="19" rx="3" className="fill-surface-raised" />
              <rect x="3" y="4" width="18" height="3" rx="1.5" opacity=".65" />
              <rect x="3" y="10" width="10" height="2" rx="1" opacity=".35" />
              <circle cx="22" cy="14" r="2.5" />
            </g>
          ))}
        </g>
      ));
    case 'list':
      return series.map((tone, i) => (
        <g key={tone} transform={`translate(8 ${String(8 + 21 * i)})`}>
          <rect y="2" width="100" height="17" rx="5" opacity=".13" />
          <rect width="100" height="17" rx="5" className="fill-surface-raised stroke-current/25" />
          <rect x="6" y="4" width="9" height="9" rx="2" opacity={i === 2 ? 1 : 0.3} />
          <path d="M8 8l2 2 3-4" className="fill-none stroke-surface-raised" strokeWidth="1.5" />
          <rect x="21" y="5" width={i === 1 ? 49 : 36} height="3.5" rx="1.7" opacity=".75" />
          <rect x="21" y="11" width={i === 2 ? 18 : 25} height="2" rx="1" opacity=".3" />
          <circle cx="89" cy="8.5" r="4" className={tone} />
        </g>
      ));
    case 'sheet':
      return (
        <>
          <rect x="9" y="12" width="98" height="56" rx="5" opacity=".14" />
          <rect
            x="9"
            y="9"
            width="98"
            height="56"
            rx="5"
            className="fill-surface-raised stroke-current/30"
          />
          <rect x="12" y="12" width="92" height="10" rx="2" opacity=".18" />
          <path
            d="M16 17h23m17 0h15m13 0h12"
            className="stroke-current"
            strokeWidth="3"
            strokeLinecap="round"
          />
          <path d="M50 11v51M79 11v51M12 37h92M12 50h92" className="stroke-divider" />
          {series.map((tone, i) => (
            <g key={tone} transform={`translate(15 ${String(26 + i * 13)})`}>
              <rect y="3" width={i === 1 ? 21 : 29} height="3.5" rx="1.5" opacity=".45" />
              <rect x="40" width="18" height="9" rx="4" className={tone} opacity=".25" />
              <rect x="44" y="3" width="10" height="3" rx="1.5" className={tone} />
              <rect x="69" y="3" width="14" height="3.5" rx="1.5" opacity=".45" />
            </g>
          ))}
        </>
      );
    case 'calendar':
      return (
        <>
          <rect x="16" y="12" width="84" height="58" rx="6" opacity=".14" />
          <rect
            x="16"
            y="9"
            width="84"
            height="58"
            rx="6"
            className="fill-surface-raised stroke-current/30"
          />
          <rect x="20" y="13" width="76" height="10" rx="3" opacity=".2" />
          <path
            d="M28 7v9M88 7v9"
            className="stroke-current"
            strokeWidth="5"
            strokeLinecap="round"
          />
          {Array.from({ length: 21 }, (_, i) => (
            <rect
              key={i}
              x={22 + 10.6 * (i % 7)}
              y={28 + 12 * Math.floor(i / 7)}
              width="8"
              height="8"
              rx="2"
              opacity={i === 9 ? 1 : 0.18}
            />
          ))}
          <rect x="32" y="28" width="30" height="8" rx="3" opacity=".6" />
          <rect x="64" y="52" width="19" height="8" rx="3" className="fill-series-3" />
        </>
      );
    case 'timeline':
      return (
        <>
          <rect
            x="5"
            y="9"
            width="106"
            height="58"
            rx="6"
            className="fill-surface-raised stroke-current/25"
          />
          <path d="M16 16v45m16 0V16m16 0v45m16 0V16m16 0v45m16 0V16" className="stroke-divider" />
          {series.map((tone, i) => (
            <rect
              key={tone}
              x={13 + i * 24}
              y={18 + i * 15}
              width={i === 1 ? 46 : 36}
              height="10"
              rx="4"
              className={tone}
            />
          ))}
        </>
      );
    case 'gallery':
      return [...series, ...series.slice().reverse()].map((tone, i) => (
        <g key={i} transform={`translate(${String(6 + 36 * (i % 3))} ${String(i < 3 ? 8 : 40)})`}>
          <rect width="31" height="28" rx="4" className="fill-surface-raised stroke-current/20" />
          <rect x="3" y="3" width="25" height="14" rx="2" className={tone} opacity=".3" />
          <path d="M4 16l7-8 5 5 4-4 7 7Z" className={tone} opacity=".65" />
          <rect x="4" y="20" width="18" height="3" rx="1.5" className={tone} />
        </g>
      ));
    case 'checklist':
    case 'query':
    case 'outline':
      return (
        <>
          {series.map((tone, i) => (
            <g
              key={tone}
              transform={`translate(${String(9 + (kind === 'outline' ? i * 12 : 0))} ${String(8 + i * 21)})`}
            >
              <rect
                width={kind === 'outline' ? 96 - i * 12 : 96}
                height="17"
                rx="4"
                className="fill-surface-raised stroke-current/30"
              />
              {kind === 'checklist' ? (
                <>
                  <rect
                    x="4"
                    y="3"
                    width="11"
                    height="11"
                    rx="3"
                    className={i === 1 ? 'fill-none stroke-current' : tone}
                  />
                  {i !== 1 ? (
                    <path
                      d="M6 8l3 3 4-5"
                      className="fill-none stroke-surface-raised"
                      strokeWidth="2"
                    />
                  ) : null}
                </>
              ) : kind === 'outline' ? (
                <path d="M5 5l5 4-5 4" className="fill-none stroke-current" strokeWidth="2.5" />
              ) : (
                <circle cx="10" cy="8" r="4" className={tone} />
              )}
              <rect x="20" y="7" width={i === 1 ? 28 : 43} height="4" rx="2" opacity=".65" />
            </g>
          ))}
          {kind === 'query' ? (
            <g className="stroke-series-3 fill-surface-raised" strokeWidth="5">
              <circle cx="87" cy="39" r="13" />
              <path d="M97 49l10 11" strokeLinecap="round" />
            </g>
          ) : null}
        </>
      );
    case 'habit_tracker':
    case 'matrix':
      return kind === 'matrix' ? (
        <>
          {[...series, 'fill-series-4'].map((tone, i) => (
            <g
              key={tone}
              transform={`translate(${String(8 + (i % 2) * 51)} ${String(i < 2 ? 6 : 40)})`}
              className={tone}
            >
              <rect width="47" height="30" rx="5" opacity=".23" />
              <rect x="5" y="5" width="19" height="4" rx="2" />
              <rect
                x="5"
                y="13"
                width={i === 1 ? 22 : 36}
                height="11"
                rx="3"
                className="fill-surface-raised"
              />
            </g>
          ))}
        </>
      ) : (
        <>
          {series.map((tone, i) => (
            <g key={tone} transform={`translate(6 ${String(10 + i * 21)})`} className={tone}>
              <rect x="1" y="4" width="20" height="5" rx="2" />
              {[0, 1, 2, 3, 4, 5, 6].map((n) => (
                <rect
                  key={n}
                  x={26 + n * 11}
                  y="2"
                  width="9"
                  height="10"
                  rx="3"
                  opacity={n > 4 || n === i + 1 ? 0.16 : 1}
                />
              ))}
            </g>
          ))}
        </>
      );
    case 'chart':
      return (
        <>
          <path d="M8 65h100" className="stroke-current/50" strokeWidth="2" />
          {[29, 48, 21, 36, 57, 39].map((h, i) => (
            <rect
              key={h}
              x={12 + i * 16}
              y={63 - h}
              width="12"
              height={h}
              rx="3"
              className={series[i % 3]}
            />
          ))}
        </>
      );
    case 'graph':
      return (
        <>
          <path
            d="M17 22L53 40L42 64M53 40L81 12L99 51L53 40M17 22L81 12"
            className="fill-none stroke-current/55"
            strokeWidth="3"
          />
          <circle cx="17" cy="22" r="8" className="fill-series-3" />
          <circle cx="42" cy="64" r="6" className="fill-series-4" />
          <circle cx="81" cy="12" r="7" className="fill-series-2" />
          <circle cx="99" cy="51" r="9" className="fill-series-3" />
          <circle cx="53" cy="40" r="12" />
        </>
      );
    case 'drive':
      return (
        <>
          <path d="M14 59V20Q14 13 21 13H47L56 21H92Q99 21 99 28V60Z" className="fill-series-2" />
          <rect x="23" y="26" width="68" height="29" rx="4" className="fill-surface-raised" />
          <path
            d="M14 61L9 38Q8 33 14 33H102Q108 33 107 38L102 61Q101 65 96 65H20Q15 65 14 61Z"
            className="fill-series-3"
          />
        </>
      );
    case 'properties':
    case 'form':
    case 'interactive_form':
      return (
        <>
          {kind === 'interactive_form' ? (
            <rect
              x="29"
              y="3"
              width="71"
              height="61"
              rx="5"
              className="fill-series-3"
              opacity=".6"
            />
          ) : null}
          <rect
            x="17"
            y="8"
            width="75"
            height="62"
            rx="6"
            className="fill-surface-raised stroke-current/35"
          />
          <rect x="25" y="15" width="28" height="5" rx="2" />
          {series.map((tone, i) => (
            <g key={tone} transform={`translate(25 ${String(26 + 13 * i)})`}>
              <rect width={kind === 'properties' ? 21 : 59} height="9" rx="3" opacity=".17" />
              <rect
                x={kind === 'properties' ? 26 : 4}
                y="2"
                width={i === 1 ? 19 : 30}
                height="5"
                rx="2"
                className={tone}
              />
            </g>
          ))}
          {kind === 'interactive_form' ? (
            <g>
              <circle cx="91" cy="55" r="13" className="fill-series-3" />
              <path
                d="M84 55h13m-6-6 6 6-6 6"
                className="fill-none stroke-surface-raised"
                strokeWidth="3"
              />
            </g>
          ) : null}
        </>
      );
    default:
      return null;
  }
}

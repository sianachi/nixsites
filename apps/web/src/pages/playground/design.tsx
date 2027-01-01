import { Button, Dialog, Icon, Input, Select, useUndo } from '@nix/ui';
import { Compass, Flower, Rocket } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { ThemePaletteSchema } from '@nix/web-foundation/theme/theme-store';
import { useWorkspace, type Space } from './workspace';

export const symbols = { Rocket, Compass, Flower };
export function Landscape({ cover }: { cover: Space['cover'] }): ReactNode {
  return (
    <svg
      aria-hidden="true"
      className="h-21 w-full bg-linear-to-r from-accent/8 via-accent/20 to-accent/5 text-accent-text sm:h-28"
      viewBox="0 0 800 125"
      preserveAspectRatio="xMidYMid slice"
    >
      {cover === 'Orbit' ? (
        <g fill="currentColor">
          <circle cx="540" cy="58" r="42" opacity=".7" />
          {[95, 175, 265, 365].map((r) => (
            <ellipse
              key={r}
              cx="540"
              cy="58"
              rx={r}
              ry={r * 0.3}
              transform="rotate(-12 540 58)"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              opacity=".4"
            />
          ))}
          <circle cx="290" cy="77" r="15" />
          <circle cx="630" cy="28" r="7" />
          <circle cx="716" cy="79" r="22" opacity=".5" />
        </g>
      ) : (
        <>
          <circle cx="546" cy="50" r="33" className="fill-background" />
          <g fill="currentColor">
            {cover === 'Waves' ? (
              <>
                <path opacity=".25" d="M0 75 Q100 12 200 75 T400 75 T600 75 T800 75 V125H0Z" />
                <path opacity=".45" d="M0 88 Q100 155 200 88 T400 88 T600 88 T800 88 V125H0Z" />
                <path opacity=".75" d="M0 106 Q100 65 200 106 T400 106 T600 106 T800 106 V125H0Z" />
              </>
            ) : (
              <>
                <path
                  opacity=".22"
                  d="M0 33L105 75 213 22 350 80 427 40 511 79 647 44 730 80 800 32V125H0Z"
                />
                <path opacity=".4" d="M0 89Q105 6 265 85T538 89T800 50V125H0Z" />
                <path opacity=".65" d="M0 100Q140 44 298 91T577 85T800 103V125H0Z" />
                <path d="M0 100Q160 135 384 96T800 116V125H0Z" />
              </>
            )}
          </g>
          <path
            d="M424 21q8 0 12 6q4-6 12-6m-47 12q6 0 9 5q3-5 9-5m209-4q6 0 9 5q3-5 9-5"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </>
      )}
    </svg>
  );
}
export function Design(): ReactNode {
  const { space, theme, setDialog, change } = useWorkspace();
  const before = { name: space.name, cover: space.cover, icon: space.icon };
  const [draft, setDraft] = useState(before);
  const [palette, setPalette] = useState(theme.palette);
  const [mode, setMode] = useState(theme.ground);
  const undo = useUndo();
  return (
    <Dialog
      open
      title="Personalise your workspace"
      onClose={() => {
        setDialog(null);
      }}
    >
      <form
        className="grid gap-3 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!draft.name.trim()) return;
          change(() => ({ ...draft, name: draft.name.trim() }));
          theme.setTheme(mode, palette);
          setDialog(null);
          undo.push('Updated your workspace', () => {
            change(() => before);
            theme.setTheme(theme.mode, theme.palette);
          });
        }}
      >
        <div className="overflow-hidden rounded-md">
          <Landscape cover={draft.cover} />
        </div>
        <label htmlFor="desk-name" className="grid gap-1 font-semibold">
          Workspace name
          <Input
            id="desk-name"
            value={draft.name}
            onChange={(e) => {
              setDraft({ ...draft, name: e.target.value });
            }}
            maxLength={40}
          />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label htmlFor="desk-Icon">
            Icon
            <Select
              id="desk-Icon"
              value={draft.icon}
              onChange={(e) => {
                setDraft({ ...draft, icon: e.target.value as Space['icon'] });
              }}
            >
              {Object.keys(symbols).map((v) => (
                <option key={v}>{v}</option>
              ))}
            </Select>
          </label>
          <label htmlFor="desk-Cover">
            Cover
            <Select
              id="desk-Cover"
              value={draft.cover}
              onChange={(e) => {
                setDraft({ ...draft, cover: e.target.value as Space['cover'] });
              }}
            >
              {['Hills', 'Waves', 'Orbit'].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </Select>
          </label>
          <label htmlFor="desk-Palette">
            Palette
            <Select
              id="desk-Palette"
              value={palette}
              onChange={(e) => {
                setPalette(ThemePaletteSchema.parse(e.target.value));
              }}
            >
              {ThemePaletteSchema.options.map((v) => (
                <option key={v} value={v}>
                  {v.charAt(0).toUpperCase() + v.slice(1)}
                </option>
              ))}
            </Select>
          </label>
          <label htmlFor="desk-Theme">
            Theme
            <Select
              id="desk-Theme"
              value={mode}
              onChange={(e) => {
                setMode(e.target.value === 'dark' ? 'dark' : 'light');
              }}
            >
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </Select>
          </label>
        </div>
        <Button disabled={!draft.name.trim()} type="submit">
          <Icon icon={symbols[draft.icon]} />
          Apply changes
        </Button>
      </form>
    </Dialog>
  );
}

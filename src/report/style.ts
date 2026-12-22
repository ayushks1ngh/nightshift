/** The report's colours. Text ones pass WCAG AA (4.5:1) on both `bg` and `card`; a test checks it. */
export const THEMES = {
  light: {
    bg: "#faf8f3",
    card: "#ffffff",
    ink: "#22262b",
    muted: "#59616b",
    line: "#ddd8cb",
    link: "#1f5fbf",
    good: "#1a6b3c",
    bad: "#b3261e",
    pause: "#6b5300",
  },
  dark: {
    bg: "#15181d",
    card: "#1d2127",
    ink: "#e8e6e1",
    muted: "#a9b0ba",
    line: "#3a414b",
    link: "#8ab8ff",
    good: "#7fd6a0",
    bad: "#ff9d94",
    pause: "#e3c46b",
  },
} as const;

const vars = (theme: Record<string, string>) =>
  Object.entries(theme)
    .map(([name, value]) => `--${name}:${value}`)
    .join(";");

/** The report's whole stylesheet: no web font, no import, no outside file. */
export const CSS = `
:root{color-scheme:light dark;${vars(THEMES.light)}}
@media screen and (prefers-color-scheme:dark){:root{${vars(THEMES.dark)}}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;overflow-wrap:anywhere}
main{max-width:860px;margin:0 auto;padding:40px 20px 56px}
h1{font-size:2rem;line-height:1.2;margin:0 0 8px}
h2{font-size:1.35rem;margin:44px 0 10px;padding-top:18px;border-top:1px solid var(--line)}
h3{font-size:1.08rem;line-height:1.4;margin:0 0 4px}
p,ul,table{margin:0 0 12px}
ul{padding-left:20px}
li{margin:3px 0}
a{color:var(--link)}
code{font:.88em ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.lead{font-size:1.15rem;margin-bottom:10px}
.small,.sub{color:var(--muted);font-size:.88rem}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:18px 20px;margin:0 0 16px}
.checks{list-style:none;padding:0;margin:12px 0}
.checks li{display:grid;grid-template-columns:5.2em 1fr;gap:10px;padding:7px 0;border-top:1px solid var(--line);margin:0}
.checks .sub{display:block}
.mark{font-weight:650;white-space:nowrap}
.yes{color:var(--good)}
.no{color:var(--bad)}
.not_run{color:var(--muted)}
table{width:100%;border-collapse:collapse;font-size:.92rem}
th,td{text-align:left;vertical-align:top;padding:6px 10px 6px 0;border-bottom:1px solid var(--line)}
th{white-space:nowrap}
th.count{min-width:4.5em}
th.group{white-space:normal;padding-top:14px}
summary{cursor:pointer;color:var(--link)}
details{margin:0 0 12px}
.scroll{overflow-x:auto}
svg.night{display:block;width:100%;min-width:680px;height:auto;font:12px system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif}
.row{fill:var(--ink)}
.halo{paint-order:stroke;stroke:var(--bg);stroke-width:4px}
.axis{fill:var(--muted);text-anchor:middle}
.on-bar{fill:#fff;font:600 11px system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;text-anchor:middle}
.grid{stroke:var(--line)}
.hatch{stroke:var(--pause);stroke-width:1;stroke-opacity:.55;fill:none}
.band{stroke:var(--pause)}
.kill{stroke:var(--bad);stroke-width:2.5}
.stop{stroke:var(--ink);stroke-width:2.5;stroke-dasharray:5 2}
.resume{stroke:var(--good);stroke-width:2.5;stroke-dasharray:6 3}
.l-pause{fill:var(--pause)}
.l-kill{fill:var(--bad);font-weight:600}
.l-stop,.group-name{fill:var(--ink);font-weight:600}
.l-resume{fill:var(--good);font-weight:600}
.legend{list-style:none;display:flex;flex-wrap:wrap;gap:4px 16px;padding:0;font-size:.88rem}
.legend svg{vertical-align:-3px}
footer{margin-top:44px;padding-top:16px;border-top:1px solid var(--line);color:var(--muted);font-size:.88rem}
@media print{
:root{color-scheme:light;--bg:#ffffff}
body{font-size:11pt}
main{max-width:none;padding:0}
.card,tr,.checks li,svg.night{break-inside:avoid}
h2,h3{break-after:avoid}
.scroll{overflow:visible}
svg.night{min-width:0}
svg{-webkit-print-color-adjust:exact;print-color-adjust:exact}
details::details-content{content-visibility:visible;height:auto}
}
`;

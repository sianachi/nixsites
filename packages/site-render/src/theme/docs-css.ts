/** The built-in docs layout. The blog and custom layouts keep their existing stylesheet. */
export const DOCS_CSS = `
.nix-top-inner,.nix-main,.nix-foot-inner{max-width:77rem}
.nix-brand{gap:.35rem;overflow-wrap:anywhere}
.nix-brand img{flex:none}
.nix-theme{width:2.75rem;height:2.75rem}
.nix-docs-home{display:grid;grid-template-columns:minmax(0,1.55fr) minmax(0,1fr);align-items:center;gap:1.6rem 5vw;padding:calc(clamp(2rem,5vw,4.5rem) * var(--rhythm)) 0}
.nix-docs-home .nix-hero-title{font-size:clamp(2rem,4.25vw,3.5rem);max-width:26ch;letter-spacing:-.033em;line-height:1.09;overflow-wrap:anywhere}
.nix-docs-home .nix-hero-lead{font-size:clamp(1.08rem,1.65vw,1.23rem);max-width:57ch;margin:1.15rem 0 0;line-height:1.55}
.nix-search-expanded input{width:100%;height:3.5rem;padding-left:3rem;font-size:1.0625rem;border-radius:var(--radius-md);border-color:color-mix(in oklab,var(--link) 56%,var(--ground));background:var(--ground)}
.nix-search-expanded kbd{right:1rem}
.nix-search-expanded::before,.nix-search-expanded::after{position:absolute;content:'';pointer-events:none;color:var(--link)}
.nix-search-expanded::before{top:calc(50% - .625rem);left:1.125rem;width:1rem;height:1rem;border:2px solid;border-radius:50%}
.nix-search-expanded::after{top:calc(50% + .375rem);left:1.85rem;width:.5rem;border-bottom:2px solid;transform:rotate(45deg)}
.nix-search-expanded .nix-search-panel{width:100%;z-index:2}
.nix-map-root{font:700 1rem var(--sans)}
.nix-map-branches{grid-template-columns:repeat(auto-fit,minmax(min(16rem,100%),1fr));row-gap:1.75rem}
.nix-map-branch{min-width:0;overflow-wrap:anywhere}
.nix-map-branch>a{align-items:center}
.nix-map-branch a:hover{text-decoration:underline}
.nix-map-branch>p{font:400 .9375rem var(--sans);margin-bottom:.75rem}
.nix-map-branch .nix-tree a{display:block;color:var(--link);font-weight:700;font-size:1rem;padding:.25rem 0}
.nix-map-branch .nix-tree ul>li::before{height:1.125rem}
.nix-home-body{border-top:1px solid var(--border);padding-top:2.4rem}
.nix-side-tree a[aria-current=page]{color:var(--link)}
.nix-docs-article .nix-title{overflow-wrap:anywhere}
@media (max-width:58rem){
  .nix-docs-home{grid-template-columns:minmax(0,1fr)}
  .nix-search-expanded{max-width:38rem}
  .nix-map-branch .nix-tree a{padding:.6rem 0;min-height:2.75rem}
  .nix-map-branch .nix-tree ul>li::before{height:1.45rem}
}
@media (min-width:40.01rem) and (max-width:58rem){
  .nix-map-branches{grid-template-columns:repeat(2,minmax(0,1fr));border:0;margin:1rem 0 0}
  .nix-map-branch{border-top:1px solid var(--border);padding:1.5rem 0 0}
  .nix-map-branch::before{left:.27rem;top:0;width:0;height:1.25rem;border-top:0;border-left:1px solid var(--border)}
}
@media (max-width:40rem){
  .nix-nav{overflow:visible}
  .nix-nav ul{flex-wrap:wrap;white-space:normal;gap:0 1rem}
  .nix-search kbd{display:none}
  .nix-search input{padding-right:.85rem}
  .nix-map-branches{grid-template-columns:1fr;row-gap:.75rem}
  .nix-map-branch>a{min-height:2.75rem}
  .nix-map-branch::before{top:2.75rem}
  .nix-map-branch>p{margin:.1rem 0 .3rem 1.15rem}
  .nix-sidebar-mobile summary,.nix-toc-folded summary{min-height:2.75rem;align-content:center}
}
@media print{.nix-search-expanded{display:none}}
`;

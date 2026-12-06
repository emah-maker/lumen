// The Threshold mark, drawn in SVG so it can animate and use the page tokens: a cream doorway and an amber floor on an
// oxblood tile. `sweep` (a changing number) restarts a band of light that crosses the seam where the planes meet;
// under reduced motion the band is skipped and the words next to the mark say what happened.
'use strict';

(function mark(g) {
  const { useId } = React;
  const html = htm.bind(React.createElement);
  const L = (g.Lumen = g.Lumen || {});

  function Mark({ size = 28, sweep = 0, label = '' }) {
    const uid = useId().replace(/:/g, '');
    const clip = 'tile' + uid;
    const grad = 'band' + uid;
    return html`<svg key=${sweep} class=${'mark' + (sweep ? ' sweep' : '')} width=${size} height=${size} viewBox="0 0 1250 1250" role=${label ? 'img' : undefined} aria-label=${label || undefined} aria-hidden=${label ? undefined : 'true'} focusable="false">
      <defs>
        <clipPath id=${clip}><rect x="38" y="42" width="1174" height="1173" rx="285" /></clipPath>
        <linearGradient id=${grad} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stop-opacity="0" />
          <stop offset="0.5" stop-opacity="0.95" />
          <stop offset="1" stop-opacity="0" />
        </linearGradient>
      </defs>
      <g clip-path=${'url(#' + clip + ')'}>
        <rect class="m-bg" width="1250" height="1250" />
        <path class="m-floor" d="M358 892L553 788L1250 1064V1250H358Z" />
        <path class="m-door" d="M358 381L553 285V788L358 892Z" />
        <rect class="m-beam" x="-420" y="0" width="380" height="1250" fill=${'url(#' + grad + ')'} />
      </g>
    </svg>`;
  }

  L.Mark = Mark;
}(window));

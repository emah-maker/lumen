// The interactive example's content. Every figure in `sheets` is copied from the two manufacturer documents named
// in each sheet's `url`, checked row by row against the PDFs (Faulhaber, Edition 2026 Jul. 28, page 1; maxon,
// catalog page 309, March 2025 edition). The conversation in `thread` is illustrative: written for this page,
// and every number it quotes is one of the cells below.
'use strict';

(function data(g) {
  const L = (g.Lumen = g.Lumen || {});

  L.sheets = {
    f: {
      id: 'f',
      maker: 'Faulhaber',
      tab: 'Faulhaber 3274 BP4',
      host: 'faulhaber.com',
      title: 'Brushless DC-Servomotors, 4 Pole Technology, Series 3274 ... BP4',
      edition: 'Edition 2026 Jul. 28, page 1 of 2',
      url: 'https://www.faulhaber.com/fileadmin/Import/Media/EN_3274_BP4_DFF.pdf',
      cols: ['012 BP4', '018 BP4', '024 BP4', '036 BP4', '048 BP4'],
      focus: 3,
      focusNote: 'The 036 BP4 column (36 V) is tinted.',
      groups: [
        {
          title: 'Values at 22°C and nominal voltage',
          rows: [
            { id: 'f-volt', label: 'Nominal voltage', sym: 'UN', vals: ['12', '18', '24', '36', '48'], unit: 'V' },
            { id: 'f-n0', label: 'No-load speed', sym: 'n0', vals: ['8 820', '9 090', '8 820', '9 090', '8 820'], unit: 'min-1' },
            { id: 'f-stall', label: 'Stall torque', sym: 'MH', vals: ['2 660', '2 650', '2 650', '2 640', '2 650'], unit: 'mNm' },
            { id: 'f-slope', label: 'Slope of n-M curve', sym: 'Δn/ΔM', vals: ['3,05', '3,15', '3,06', '3,16', '3,06'], unit: 'min-1/mNm' },
            { id: 'f-rth', label: 'Thermal resistance', sym: 'Rth1 / Rth2', span: '1,1 / 7,9', unit: 'K/W' },
            { id: 'f-tmotor', label: 'Operating temperature range, motor', sym: '', span: '-40 ... +125', unit: '°C' },
            { id: 'f-twind', label: 'Operating temperature range, winding, max. permissible', sym: '', span: '+150', unit: '°C' },
            { id: 'f-mass', label: 'Mass', sym: '', span: '325', unit: 'g' },
          ],
        },
        {
          id: 'f-ratedhead',
          title: 'Rated values for continuous operation',
          rows: [
            { id: 'f-rated', label: 'Rated torque', sym: 'MN', vals: ['158', '153', '158', '153', '158'], unit: 'mNm' },
            { id: 'f-rcur', label: 'Rated current (thermal limit)', sym: 'IN', vals: ['13,8', '9,18', '6,88', '4,58', '3,44'], unit: 'A' },
            { id: 'f-rspeed', label: 'Rated speed', sym: 'nN', vals: ['8 420', '8 660', '8 420', '8 660', '8 420'], unit: 'min-1' },
          ],
        },
      ],
      notes: [
        { id: 'f-note', text: 'Note: Rated values are calculated with nominal voltage and at a 22°C ambient temperature. The Rth2 value has been reduced by 50%.' },
      ],
    },
    m: {
      id: 'm',
      maker: 'maxon',
      tab: 'maxon EC-i 40',
      host: 'maxongroup.com',
      title: 'EC-i 40 ∅40 mm, brushless, 70 watt, High Torque',
      edition: 'Catalog page 309, March 2025 edition',
      url: 'https://www.maxongroup.com/medias/sys_master/root/9406692130846/Cataloge-Page-EN-309.pdf',
      cols: ['496654', '496655', '496656'],
      focus: 1,
      focusNote: 'The 496655 column (36 V) is tinted.',
      groups: [
        {
          title: 'Motor data, values at nominal voltage',
          rows: [
            { id: 'm-volt', no: '1', label: 'Nominal voltage', vals: ['18', '36', '48'], unit: 'V' },
            { id: 'm-n0', no: '2', label: 'No load speed', vals: ['7840', '7390', '4930'], unit: 'rpm' },
            { id: 'm-nomspeed', no: '4', label: 'Nominal speed', vals: ['6890', '6450', '4100'], unit: 'rpm' },
            { id: 'm-nomtorque', no: '5', label: 'Nominal torque', vals: ['105', '130', '152'], unit: 'mNm' },
            { id: 'm-contcur', no: '6', label: 'Nominal current (max. continuous current)', vals: ['4.9', '2.74', '1.56'], unit: 'A' },
            { id: 'm-stall', no: '7', label: 'Stall torque', vals: ['932', '1030', '931'], unit: 'mNm' },
            { id: 'm-stallcur', no: '8', label: 'Stall current', vals: ['91.7', '61.8', '21.4'], unit: 'A' },
            { id: 'm-grad', no: '14', label: 'Speed/torque gradient', vals: ['3.99', '2.62', '2.52'], unit: 'rpm/mNm' },
          ],
        },
        {
          title: 'Thermal data and other specifications',
          rows: [
            { id: 'm-rth1', no: '17', label: 'Thermal resistance housing-ambient', span: '8.17', unit: 'K/W' },
            { id: 'm-rth2', no: '18', label: 'Thermal resistance winding-housing', span: '2.27', unit: 'K/W' },
            { id: 'm-amb', no: '21', label: 'Ambient temperature', span: '-40...+100', unit: '°C' },
            { id: 'm-wind', no: '22', label: 'Max. winding temperature', span: '+155', unit: '°C' },
            { id: 'm-weight', no: '31', label: 'Weight of motor', span: '250', unit: 'g' },
          ],
        },
      ],
      notes: [
        { id: 'm-nominal', text: 'Values listed in the table are nominal.' },
        { id: 'm-legend', text: 'Operating range chart: Continuous operation. Continuous operation with reduced thermal resistance Rth2 50%. Intermittent operation.' },
      ],
    },
  };

  // Content segments: a string, or { c: <row id>, tab, label } for a clickable source.
  const C = (tab, c, label) => ({ c, tab, label });

  L.thread = {
    u1: { id: 'u1', who: 'you', text: 'I need 120 mNm of continuous torque at 6,000 rpm from a 36 V bus. Which of these two motors fits?' },
    a1: {
      id: 'a1',
      who: 'claude',
      blocks: [
        { t: 'p', parts: ['Both clear it on paper, and the Faulhaber has the bigger margin.'] },
        {
          t: 'ul',
          items: [
            [C('f', 'f-rated', 'Faulhaber 3274 G 036 BP4: 153 mNm rated torque'), ' at ', C('f', 'f-rspeed', '8,660 rpm'), '. About 28% over your 120.'],
            [C('m', 'm-nomtorque', 'maxon EC-i 40, 496655: 130 mNm nominal torque'), ' at ', C('m', 'm-nomspeed', '6,450 rpm'), '. About 8% over.'],
          ],
        },
        { t: 'p', parts: ['Speed is covered too. Both are specified at 36 V, your bus, and both still turn faster than 6,000 rpm at full rated torque, so a lighter 120 mNm load fits.'] },
        {
          t: 'p',
          parts: ['The trade is weight: maxon is ', C('m', 'm-weight', '250 g'), ', Faulhaber is ', C('f', 'f-mass', '325 g'), '. I would take the Faulhaber unless weight matters more than margin.'],
        },
      ],
    },
    u2: { id: 'u2', who: 'you', text: 'Check the torque ratings. Are we comparing continuous torque or stall torque?' },
    a2: {
      id: 'a2',
      who: 'codex',
      blocks: [
        { t: 'p', parts: ['Continuous, on both sides. Stall torque is a separate row, and sizing from it would give the wrong answer.'] },
        {
          t: 'ul',
          items: [
            ['maxon prints ', C('m', 'm-nomtorque', 'Nominal torque 130 mNm'), ' next to ', C('m', 'm-contcur', 'Nominal current (max. continuous current)'), '. Its ', C('m', 'm-stall', 'stall torque'), ' is 1030 mNm.'],
            ['Faulhaber prints ', C('f', 'f-rated', 'Rated torque 153 mNm'), ' under ', C('f', 'f-ratedhead', 'Rated values for continuous operation'), '. Its ', C('f', 'f-stall', 'stall torque'), ' is 2,640 mNm.'],
          ],
        },
        { t: 'p', parts: ['By stall torque the Faulhaber looks about 2.6 times stronger. By continuous torque it is about 1.18 times (153 divided by 130). Your requirement is continuous, so 153 and 130 are the right numbers.'] },
        {
          t: 'p',
          parts: [
            'One thing to check before you trust the margins. ',
            C('f', 'f-note', 'Faulhaber says its rated values assume 22°C ambient and Rth2 reduced by 50%'),
            ', which means a motor mounted so it can shed heat. ',
            C('m', 'm-nominal', 'maxon only says its values are nominal'),
            ', and ',
            C('m', 'm-legend', 'its operating-range chart has a separate band for reduced Rth2'),
            '. The two ratings may not be like for like thermally.',
          ],
        },
        { t: 'p', parts: ['So the ranking holds: both fit 120 mNm continuous, the Faulhaber with more room (about 28% against 8%). With only 8% on the maxon, I would confirm its thermal mounting before committing.'] },
      ],
    },
  };

  L.models = [
    { id: 'auto', name: 'Auto', sub: 'Lumen picks a model for each message', live: false },
    { id: 'claude', name: 'Claude', sub: 'Claude Code, your sign-in', live: true },
    { id: 'codex', name: 'Codex', sub: 'Your sign-in', live: true },
    { id: 'grok', name: 'Grok Build', sub: 'Your sign-in', live: false },
    { id: 'agy', name: 'Antigravity', sub: 'Your sign-in', live: false },
  ];

  L.followUp = 'Check the torque ratings. Are we comparing continuous torque or stall torque?';
}(window));

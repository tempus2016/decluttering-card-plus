/*
 * #617: the Dashboard health panel ran its whole sweep on every render, and the card editor
 * renders it on every state change Home Assistant sends. On a dashboard of many templates
 * that froze the editor. The sweep is now kept until the dashboard, the borrowed templates
 * or what has been read from other dashboards changes; and a place's templates are worked
 * out once per dashboard rather than on every ask.
 */
const { check } = require('./check');
const {
  collectTemplates,
  setLibraryForTest,
  setReadDashboardForTest,
  templatesReadVersion,
} = require('../.test-build/templates.js');
const { HealthSweep } = require('../.test-build/health-findings.js');

const dashboard = () => ({
  decluttering_templates: {
    base: { card: { type: 'markdown', content: '[[a]] [[b]]' }, default: [{ a: 'one' }] },
    child: { extends: 'base', card: { type: 'markdown', content: '[[a]] [[b]] [[c]]' } },
    unused: { card: { type: 'markdown', content: 'nothing' } },
  },
  decluttering_template_defaults: { child: [{ c: 'three' }] },
  views: [
    {
      title: 'One',
      decluttering_defaults: [{ b: 'view' }],
      cards: [
        { type: 'custom:decluttering-card-plus', template: 'child' },
        { type: 'custom:decluttering-card-plus', template: 'missing' },
      ],
    },
    {
      title: 'Two',
      type: 'sections',
      sections: [{ cards: [{ type: 'custom:decluttering-card-plus', template: 'base', variables: [{ zz: 1 }] }] }],
    },
  ],
});

// -------------------------------------------------------------- per-place templates (step 2)

{
  const ll = dashboard();
  const first = collectTemplates(ll, 0);
  check('a place with values asks twice and gets the same collection', collectTemplates(ll, 0) === first, true);
  check('with the place still applied', first.child.default !== undefined, true);
  const section = collectTemplates(ll, 1, undefined, 0);
  check('a section is kept too', collectTemplates(ll, 1, undefined, 0) === section, true);
  check('and is not the view one', section === first, false);

  const version = templatesReadVersion();
  setReadDashboardForTest('elsewhere-617', { views: [] });
  check('a dashboard read moves the version', templatesReadVersion() > version, true);
  check('and the place is worked out again', collectTemplates(ll, 0) === first, false);
  setReadDashboardForTest('elsewhere-617', undefined);

  const again = dashboard();
  check('a new dashboard config gets its own', collectTemplates(again, 0) === collectTemplates(ll, 0), false);

  const own = { type: 'custom:decluttering-template', template: 'child', card: { type: 'markdown', content: 'own' } };
  const withOwn = collectTemplates(ll, 0, own);
  check('a template card being edited is never kept', collectTemplates(ll, 0, own) === withOwn, false);
  check('and its edit shows', withOwn.child.card.content, 'own');
}

// ----------------------------------------------------------------------- the sweep (step 1)

{
  const sweep = new HealthSweep();
  const ll = dashboard();
  const borrowed = { ll, names: [], templates: undefined };
  const lenders = { ll, templates: {}, from: {} };
  const first = sweep.findings(ll, true, borrowed, lenders);
  check('the first render sweeps', sweep.sweeps, 1);
  check(
    'and finds the missing template',
    first.report.missingTemplates.map((each) => each.template),
    ['missing'],
  );
  check('and the unused one', first.report.unusedTemplates, ['unused']);

  // What the panel does on a state change: render again with nothing but hass new.
  const second = sweep.findings(ll, true, borrowed, lenders);
  check('a render with the same dashboard does not sweep again', sweep.sweeps, 1);
  check('and hands back the same findings', second === first, true);

  sweep.findings(dashboard(), true, borrowed, lenders);
  check('a new dashboard config sweeps again', sweep.sweeps, 2);

  const next = dashboard();
  sweep.findings(next, true, borrowed, lenders);
  const landed = { ll: next, names: ['missing'], templates: undefined };
  const after = sweep.findings(next, true, landed, lenders);
  check('the borrowed names landing sweeps again', sweep.sweeps, 4);
  check('and the borrowed template is no longer missing', after.report.missingTemplates, []);

  sweep.findings(next, true, landed, { ll: next, templates: {}, from: {} });
  check('the lenders landing sweeps again', sweep.sweeps, 5);

  setLibraryForTest({ views: [] });
  sweep.findings(next, true, landed, lenders);
  check('a library read sweeps again', sweep.sweeps, 6);
  setLibraryForTest(undefined);
}

{
  // Held back while the borrowed names load, as before.
  const sweep = new HealthSweep();
  const ll = dashboard();
  const loading = sweep.findings(ll, true, { ll }, undefined);
  check('a missing template is held back while borrowed names load', loading.report.missingTemplates, []);
  check('and the unread defaults too', loading.unreadDefaults, []);
  check('and it says it is waiting', loading.pending, true);
  const notBorrowing = sweep.findings(ll, false, undefined, undefined);
  check('a dashboard that cannot borrow says it at once', notBorrowing.report.missingTemplates.length, 1);
  check('with no older-elsewhere list before the lenders are known', notBorrowing.older, []);
}

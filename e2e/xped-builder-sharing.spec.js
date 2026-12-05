const { test, expect } = require('@playwright/test');
const { editorFixture } = require('./helpers/xped-editor');

const editor = '/physio/elearning/visual/edit';
const sharing = '**/api/elearning/expeditions/visual/sharing';

test('the Lecture Processor sharing dialog shows the learner link and manages collaborators, translator links and a new link', async ({ page }) => {
  const fixture = await editorFixture(page);
  const share = { enabled: true, collectResponses: false, token: 'first-token' };
  fixture.exp.share = { ...share };
  let members = [];
  let grants = [];
  const posts = [];
  await page.route(sharing, route => {
    const req = route.request();
    if (req.method() === 'GET') return route.fulfill({ json: { share, members, grants } });
    const body = req.postDataJSON();
    posts.push(body);
    if (body.action === 'add_member') members = [{ email: body.email, role: body.role }];
    if (body.action === 'remove_member') members = members.filter(member => member.email !== body.email);
    if (body.action === 'create_grant') {
      grants = [{ id: 'g1', label: body.label, targetLanguage: body.targetLanguage, urlPath: '/elearning/translate/new-grant' }];
    }
    if (body.rotateToken) share.token = 'second-token';
    return route.fulfill({ json: { share, members, grants } });
  });

  await page.goto(editor);
  await expect(page.locator('#el-share-visibility')).toHaveText('Link active');
  await page.locator('#el-share-btn').click();
  const dialog = page.getByRole('dialog', { name: 'Share expedition' });
  const link = dialog.getByRole('textbox', { name: 'Shareable URL' });
  await expect(link).toHaveValue(/\/first-token$/);
  await expect(dialog.locator('#el-share-qr svg')).toBeVisible();
  await expect(dialog.getByRole('link', { name: 'Open Link' })).toHaveAttribute('href', /\/first-token$/);

  const learnersTab = dialog.getByRole('tab', { name: 'Learners' });
  const collaboratorsTab = dialog.getByRole('tab', { name: 'Collaborators' });
  const translatorsTab = dialog.getByRole('tab', { name: 'Translators' });
  await learnersTab.press('ArrowRight');
  await expect(collaboratorsTab).toBeFocused();
  await expect(collaboratorsTab).toHaveAttribute('aria-selected', 'true');
  await expect(link).toBeHidden();
  const memberList = dialog.locator('#el-members-list');
  await expect(memberList).toHaveText('No collaborators invited yet.');
  await dialog.getByRole('textbox', { name: 'Collaborator email' }).fill('partner@example.org');
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(memberList).toHaveText(/partner@example\.org · Co-Editor/);
  await expect(page.locator('#el-toast')).toContainText('Collaborator added!');
  await dialog.getByRole('button', { name: 'Remove collaborator partner@example.org' }).click();
  await page.getByRole('dialog', { name: 'Remove collaborator?' }).getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(memberList).toHaveText('No collaborators invited yet.');

  await collaboratorsTab.press('End');
  await expect(translatorsTab).toBeFocused();
  await expect(translatorsTab).toHaveAttribute('aria-selected', 'true');
  await dialog.getByRole('textbox', { name: 'Translator link label' }).fill('Anna');
  await dialog.getByRole('button', { name: 'Create Link', exact: true }).click();
  await expect(dialog.getByRole('textbox', { name: 'Link for Anna (DE)' })).toHaveValue(/\/elearning\/translate\/new-grant$/);

  await learnersTab.click();
  await expect(link).toBeVisible();
  await dialog.getByRole('button', { name: 'Reset Link', exact: true }).click();
  await page.getByRole('dialog', { name: 'Reset public share URL?' }).getByRole('button', { name: 'Reset link', exact: true }).click();
  await expect(link).toHaveValue(/\/second-token$/);
  await expect(dialog.locator('#el-share-status')).toHaveText('Sharing settings saved.');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.locator('#el-share-visibility')).toHaveText('Link active');

  expect(posts).toEqual([
    { action: 'add_member', email: 'partner@example.org', role: 'edit' },
    { action: 'remove_member', email: 'partner@example.org' },
    { action: 'create_grant', role: 'translate', targetLanguage: 'de', label: 'Anna' },
    { action: 'update_public', rotateToken: true },
  ]);
});

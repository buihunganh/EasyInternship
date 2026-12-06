import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const app = process.env.APP_URL || 'http://127.0.0.1:5173';
const browser = await chromium.launch();

try {
  // Login has no role picker: the account's role decides where the user lands after signing in.
  {
    const page = await browser.newPage();
    await page.goto(`${app}/pages/login/`);
    await page.locator('body[data-ready="true"]').waitFor();
    assert.equal(await page.locator('#role-selector, .role-btn').count(), 0);
    assert.equal((await page.locator('label[for="email"]').innerText()).trim(), 'Email');
    await page.close();
    console.log('login: no role switcher.');
  }

  for (const slug of ['register']) {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${app}/pages/${slug}/`);
    await page.locator('body[data-ready="true"]').waitFor();

    const selector = page.locator('#role-selector');
    const buttons = selector.locator('.role-btn');
    assert.equal(await selector.getAttribute('role'), 'tablist');
    assert.equal(await buttons.count(), 3);
    const styles = await buttons.evaluateAll(buttons => buttons.map(button => {
      const { backgroundColor, color } = getComputedStyle(button);
      return { backgroundColor, color };
    }));
    const [selectedStyle, unselectedStyle] = styles;
    assert.notEqual(selectedStyle.backgroundColor, unselectedStyle.backgroundColor);
    assert.notEqual(selectedStyle.color, unselectedStyle.color);

    const assertSelection = async selectedIndex => {
      const states = await buttons.evaluateAll(buttons => buttons.map(button => {
        const { backgroundColor, color } = getComputedStyle(button);
        return {
          role: button.getAttribute('role'),
          selected: button.classList.contains('is-selected'),
          ariaSelected: button.getAttribute('aria-selected'),
          backgroundColor,
          color,
        };
      }));
      assert.deepEqual(states, styles.map((_, index) => {
        const selected = index === selectedIndex;
        return {
          role: 'tab',
          selected,
          ariaSelected: String(selected),
          ...(selected ? selectedStyle : unselectedStyle),
        };
      }));
    };

    await assertSelection(0);
    for (const index of [1, 2, 0]) {
      await buttons.nth(index).click();
      await assertSelection(index);
      if (slug === 'register') {
        const emailLabel = await page.locator('label[for="email"]').innerText();
        const emailHint = await page.locator('.accounts-field:has(#email) .accounts-field__hint').innerText();
        assert.equal(emailLabel.trim(), ['Email học tập hoặc cá nhân *', 'Email công việc *', 'Email cơ quan *'][index]);
        assert.equal(emailHint, [
          'Bạn sẽ dùng email này để đăng nhập.',
          'Dùng email do doanh nghiệp cấp.',
          'Dùng email do trường hoặc viện cấp.',
        ][index]);
        assert.equal(await page.locator('.accounts-field:has(#email) label + span').isVisible(), index === 0);
        assert.equal(await page.locator('#submit-btn span').first().innerText(), [
          'Tạo tài khoản sinh viên',
          'Tạo tài khoản Doanh nghiệp',
          'Tạo tài khoản Đại học / Viện',
        ][index]);
      }
    }

    await page.keyboard.press('ArrowLeft');
    await assertSelection(0);
    assert.equal(await buttons.nth(2).evaluate(button => button === document.activeElement), true);
    assert.equal(await buttons.nth(2).evaluate(button => getComputedStyle(button).outlineStyle), 'solid');
    await page.keyboard.press('Enter');
    await assertSelection(2);
    await page.keyboard.press('ArrowRight');
    assert.equal(await buttons.nth(0).evaluate(button => button === document.activeElement), true);
    await page.keyboard.press('Space');
    await assertSelection(0);
    assert.deepEqual(errors, []);
    await page.close();
    console.log(`${slug}: role switcher passed.`);
  }
} finally {
  await browser.close();
}

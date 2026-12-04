import { expect, type Locator } from '@playwright/test';

async function settle(button: Locator) {
  await button.evaluate(async (el) => {
    await Promise.all(
      el.getAnimations().map((animation) => animation.finished.catch(() => {})),
    );
  });
}

/** Measures the actual composited surface, including transparent quiet/navigation controls. */
async function palette(control: Locator) {
  return control.evaluate((el) => {
    const rgb = (value: string) => {
      const parts = value.match(/[\d.]+/g)?.map(Number) ?? [];
      return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1];
    };
    const mix = (front: number[], back: number[]) =>
      front
        .slice(0, 3)
        .map((n, i) => n * front[3]! + back[i]! * (1 - front[3]!));
    const luminance = (color: number[]) =>
      color
        .slice(0, 3)
        .map((n) => {
          const c = n / 255;
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        })
        .reduce((sum, n, i) => sum + n * [0.2126, 0.7152, 0.0722][i]!, 0);
    const contrast = (a: number[], b: number[]) => {
      const x = luminance(a),
        y = luminance(b);
      return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
    };
    const ancestors: Element[] = [];
    for (let parent: Element | null = el; parent; parent = parent.parentElement)
      ancestors.unshift(parent);
    let surface = [255, 255, 255];
    for (const ancestor of ancestors.slice(0, -1))
      surface = mix(rgb(getComputedStyle(ancestor).backgroundColor), surface);
    const style = getComputedStyle(el);
    const background = mix(rgb(style.backgroundColor), surface);
    const text = mix(rgb(style.color), background);
    return {
      background: style.backgroundColor,
      color: style.color,
      border: style.borderColor,
      borderContrast: Math.min(
        contrast(rgb(style.borderTopColor), surface),
        contrast(rgb(style.borderTopColor), background),
      ),
      textContrast: contrast(text, background),
      outline: style.outlineStyle,
      outlineWidth: parseFloat(style.outlineWidth),
      outlineContrast: contrast(rgb(style.outlineColor), surface),
      cursor: style.cursor,
    };
  });
}

/** Exercises real pointer/keyboard states without activating or submitting the control. */
export async function expectButtonStates(button: Locator) {
  const page = button.page();
  await expect(button).toBeEnabled();
  await button.scrollIntoViewIfNeeded();
  await page.mouse.move(0, 0);
  await settle(button);
  const normal = await palette(button);
  expect(normal.textContrast).toBeGreaterThanOrEqual(4.5);
  await button.hover();
  await settle(button);
  const hover = await palette(button);
  expect(hover.background).not.toBe(normal.background);
  expect(hover.textContrast).toBeGreaterThanOrEqual(4.5);
  await page.mouse.down();
  try {
    await settle(button);
    const pressed = await palette(button);
    expect(pressed.background).not.toBe(hover.background);
    expect(pressed.textContrast).toBeGreaterThanOrEqual(4.5);
  } finally {
    // Releasing away from the button prevents its action from running.
    await page.mouse.move(0, 0);
    await page.mouse.up();
  }
  await page.keyboard.press('Tab');
  await button.focus();
  await expect(button).toBeFocused();
  const focused = await palette(button);
  expect(focused.outline).toBe('solid');
  expect(focused.outlineWidth).toBeGreaterThanOrEqual(2);
  expect(focused.outlineContrast).toBeGreaterThanOrEqual(3);
}

/** A current/disabled role stays readable and cannot acquire a clickable hover/pressed appearance. */
export async function expectDisabledState(button: Locator) {
  await expect(button).toBeDisabled();
  await button.page().mouse.move(0, 0);
  await settle(button);
  const normal = await palette(button);
  await button.hover();
  await settle(button);
  expect(await palette(button)).toEqual(normal);
  expect(normal.cursor).toBe('not-allowed');
  expect(normal.textContrast).toBeGreaterThanOrEqual(4.5);
}

/** Form boundaries remain identifiable on their surface and visibly respond to pointer/keyboard input. */
export async function expectFieldStates(field: Locator) {
  await field.page().mouse.move(0, 0);
  await settle(field);
  const normal = await palette(field);
  expect(normal.textContrast).toBeGreaterThanOrEqual(4.5);
  expect(normal.borderContrast).toBeGreaterThanOrEqual(3);
  await field.hover();
  await settle(field);
  const hovered = await palette(field);
  expect(hovered.border).not.toBe(normal.border);
  expect(hovered.borderContrast).toBeGreaterThanOrEqual(3);
  await field.page().keyboard.press('Tab');
  await field.focus();
  const focused = await palette(field);
  expect(focused.outline).toBe('solid');
  expect(focused.outlineContrast).toBeGreaterThanOrEqual(3);
}

// UI actions handle expected failures inline. Surface unexpected rejections to the browser.
export function runAction(action: Promise<void>): void {
  action.catch(globalThis.reportError);
}

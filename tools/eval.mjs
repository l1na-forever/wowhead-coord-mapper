// Prints the value of a JavaScript expression evaluated on a live page, for exploring Wowhead's structure.
// Usage: node tools/eval.mjs <url> <expression>
import { launchFirefox } from './bidi.mjs';

const [url, expression] = process.argv.slice(2);
if (!url || !expression) {
  console.error('Usage: node tools/eval.mjs <url> <expression>');
  process.exit(2);
}

const browser = await launchFirefox();
try {
  await browser.navigate(url);
  console.log(JSON.stringify(await browser.evaluate(expression), null, 2));
} finally {
  await browser.close();
}

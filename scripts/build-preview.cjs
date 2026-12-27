// Build a standalone, offline pure-text UI preview. API access stays disabled outside Android.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const assets = path.join(root, 'app/src/main/assets');
let html = fs.readFileSync(path.join(assets, 'index.html'), 'utf8');
if (/media\.js|attachmentList|addAttachment|outputMode/.test(html)) {
  throw new Error('preview source still references removed media/attachment/file-export controls');
}
html = html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; img-src data:; font-src data:; connect-src \'none\'; base-uri \'none\'; form-action \'none\'">');
html = html.replace('<link rel="stylesheet" href="style.css">', () => '<style>' + fs.readFileSync(path.join(assets, 'style.css'), 'utf8') + '</style>');
html = html.replace('<link rel="stylesheet" href="vendor/katex.min.css">', () => {
  const css = fs.readFileSync(path.join(assets, 'vendor/katex.min.css'), 'utf8')
    .replace(/url\(fonts\/([^()]+\.woff2)\)/g, (_, name) => 'url(data:font/woff2;base64,' + fs.readFileSync(path.join(assets, 'vendor/fonts', name)).toString('base64') + ')')
    .replace(/,url\(fonts\/[^()]+\) format\("[^"\n]+"\)/g, '');
  return '<style>' + css + '</style>';
});
const scripts = [];
html = html.replace(/<script defer src="([^"]+)"><\/script>/g, (_, file) => {
  const code = fs.readFileSync(path.join(assets, file), 'utf8').replace(/<\/script/gi, '<\\/script');
  scripts.push('<script>' + code + '</script>');
  return '';
});
html = html.replace('</body>', () => scripts.join('\n') + '\n</body>');
const output = path.join(root, 'outputs/pocketchat-preview.html');
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, html);
console.log(output);

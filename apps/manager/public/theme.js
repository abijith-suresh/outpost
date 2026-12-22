// Run before the stylesheet loads, including on unpaired pages.
const appearance = document.cookie.match(/(?:^|;\s*)outpost-appearance=(light|dark)(?:;|$)/);
if (appearance) document.documentElement.dataset.theme = appearance[1];

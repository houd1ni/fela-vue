'use strict';

var pepka = require('pepka');
var fela = require('fela');
var felaDom = require('fela-dom');
var embedded = require('fela-plugin-embedded');
var fallback = require('fela-plugin-fallback-value');
var unit = require('fela-plugin-unit');

const emptyObject = Object.freeze({});
const types = Object.freeze({ f: 'function', o: 'object', s: 'string' });
const camelify = (str) => str.replace(/-(\w)/gu, (_s, l) => l.toUpperCase());
const splitNonEscaped = (delims) => (str) => {
    const delims_lns = pepka.map(pepka.length, delims);
    const out = [];
    let i, j, last_index = 0, delims_count = delims.length, str_len = str.length;
    for (i = 0; i < str_len; i++) {
        for (j = 0; j < delims_count; j++) {
            if (str.slice(i, i + delims_lns[j]) === delims[j]
                && str[i - 1] !== '\\') {
                out.push(str.slice(last_index, i));
                i += delims_lns[j] - 1;
                last_index = i + 1;
            }
        }
    }
    if (last_index !== str.length - 1) {
        out.push(str.slice(last_index));
    }
    return out;
};
const escape = (() => {
    const patternRE = /url\(.*?\)/g;
    const signsRE = /[,:;]/g;
    return (v) => v.replace(patternRE, (v) => v.replace(signsRE, (s) => `\\${s}`));
})();
const unescape = pepka.when(pepka.complement(pepka.isNil), pepka.replace(/([^\\])\\([^\\])/g, '$1$2'));
const valuable = pepka.both(pepka.complement(pepka.isEmpty), pepka.complement(pepka.isNil));
const join = (strings, values) => strings.reduce((accum, str, i) => accum + str + (values.length > i ? values[i] : ''), '');
pepka.typeIs('Object');
const isFunction = pepka.typeIs('Function');
const isWindow = pepka.typeIs('Window');
const isBrowser = (() => {
    try {
        return isWindow(window);
    }
    catch {
        return false;
    }
})();
const tryUnwrap = pepka.map(pepka.ifElse(isFunction, pepka.identity, pepka.prop('default')));
const callWith = (args, i, fn) => fn(...(args[i] || []));
const preparePlugins = (plugins, args) => pepka.compose(pepka.map(([i, p]) => callWith(args, i, p)), pepka.toPairs, tryUnwrap)(plugins);
const re = {
    comment: /((\s+?\/\/.*$)|\/\*(.|[\n\r])*?\*\/)/gm,
    trailing_ws: /(^|\r|\n)+[\t ]+/g,
    repeatingSeps: /([;\s]+|\s{2,})/g,
    trailingSeps: /(?:(}|{|]|)^[;\n\r ]+)|(?:[;\n\r ]+($|}|{|]))/g,
    rule: /^([\w-]+)(: *| +)(.*)$/,
    rule_free: /(^|\r|\n|;|{)\s*([a-z-]+)[ :][\t ]*?:?[\t ]*?([^;\r\n]+)/g,
    selector: /^(([\|~\$@>\*\.:&\(\)\^="\-\[\]]+).*[ ,]*)+:?$/,
    spread: /^\.\.\.(\S*)$/,
    media: /^@media /,
    delim: /\s*,\s*/g,
    trailing_colon: /(.*):$/,
    class_mod: /[.&]/,
    eol: /[\n\r]/g,
    tliterals: /css\`((.|\s)*?)\`/g,
    interp: /\${(?:[^{}]|{(?:[^{}]|{[^{}]*})*})*}/g
};

class Selector {
    s;
    rules = {};
    // @ts-disable-next it is being read in Selector.isSelector()
    __selector__ = true;
    get complex() {
        return this.s.className !== null && this.s.modifier !== null;
    }
    static isSelector(x) {
        return Boolean(x && x.__selector__);
    }
    serialize() {
        const { className, modifier } = this.s;
        return (className ? `.${className}` : '') + (modifier || '');
    }
    findClass(name, s = this) {
        if (s.s.className === name)
            return s;
        else
            for (const ruleName in s.rules) {
                const rule = s.rules[ruleName];
                if (Selector.isSelector(rule)) {
                    const res = rule.findClass(name);
                    if (res)
                        return res;
                }
            }
        return null;
    }
    constructor(selector) {
        const cls = selector.match(/^\.[\w-_]+/);
        this.s = {
            className: cls ? cls[0].slice(1) : null,
            modifier: cls ? selector.slice(cls[0].length) || null : selector
        };
    }
}

const extractRules = (s, depth = 0) => {
    const o = {};
    let tmp, full, key, newRules, k;
    for (k in s.rules) {
        tmp = s.rules[k];
        if (Selector.isSelector(tmp)) {
            tmp = tmp; // will get erased by minifier.
            full = tmp.complex ? tmp.s.className : tmp.serialize();
            key = (depth == 0 && full[0] == '.')
                ? full.slice(1)
                : full[0] == '.' ? `& ${full}` : full;
            newRules = tmp.complex
                ? { [tmp.s.modifier]: extractRules(tmp, depth + 1) }
                : extractRules(tmp, depth + 1);
            if (o[key])
                pepka.qmergeDeep(o[key], newRules);
            else
                o[key] = newRules;
        }
        else
            o[k] = tmp;
    }
    return o;
};
/** Keeps the structure of CSS to navigate and change the tree. */
class Levels {
    path = [];
    get out() {
        return extractRules(this.path[0][0]);
    }
    get depth() {
        return this.path.length;
    }
    add(selectors) {
        const curSelectors = pepka.last(this.path);
        const newCurs = [];
        for (const rawSel of selectors) {
            const sel = new Selector(rawSel);
            for (const curSel of curSelectors) {
                const fullSelector = sel.serialize();
                const old = curSel.rules[fullSelector];
                newCurs.push(old || sel);
                if (!old) {
                    curSel.rules[fullSelector] = sel;
                }
            }
        }
        this.path.push(newCurs);
    }
    merge(k, v) {
        if (valuable(v) && valuable(k)) {
            for (const o of pepka.last(this.path)) {
                o.rules[k] = v;
            }
        }
    }
    findClass(name) {
        for (const group of this.path)
            for (const s of group) {
                const res = s.findClass(name);
                if (res)
                    return res;
            }
        return null;
    }
    pop() {
        return this.path.pop();
    }
    constructor() {
        this.path.push([new Selector('__root')]);
    }
}

const t=Symbol("Placeholder"),r=r=>{let n=0;for(const e of r)e!==t&&n++;return n},n=(r,n)=>{const e=r.length,s=r.slice(),i=n.length;let o=i,c=0;for(;o&&c<e;c++)s[c]===t&&(s[c]=n[i-o],o--);for(c=e;o;c++,o--)s[c]=n[i-o];return s},e=(t,s,i)=>{const o=t.length-s.length-r(i);if(o<1)return t(...n(s,i));{const r=(...r)=>e(t,n(s,i),r);return r.$args_left=o,r}},s=t=>(...n)=>t.length>r(n)?e(t,[],n):t(...n);function i(r){return function(n,...e){return e.length>0?n===t?(r=>function(n){return n===t?r:r(n)})((t=>r(t,e[0]))):r(n,e[0]):t=>r(n,t)}}function o(t){return s(t)}const c=t=>t.length,l=/^(.*?)(8|16|32|64)(Clamped)?Array$/,u=void 0,a=1/0,f=t=>typeof t,h=t=>null===t,d=t=>"number"==f(t),b=t=>h(t)||(t=>t===u)(t),p={u:"U",b:"B",n:"N",s:"S",f:"F"},m=Symbol(),g=t=>{const r=f(t);return "object"===r?h(t)?"Null":t.constructor.name:p[r[0]]+r.slice(1)},A=i(((t,r)=>g(r)===t)),y=i(((t,r)=>t===r)),B=i(((t,r)=>{const n=g(t);if(y(n,g(r))&&(y(n,"Object")||y(n,"Array")||(e=n,l.test(e)))){if(h(t)||h(r))return y(t,r);if(y(t,r))return  true;for(const n of [t,r])for(const e in n)if(!(y(n,r)&&e in t||y(n,t)&&e in r&&B(t[e],r[e])))return  false;return  true}var e;return y(t,r)})),C=i(((t,r)=>(r.push(t),r))),z=o(((t,r,n)=>n.reduce(t,r))),S=s(((t,r,n,e)=>t(e)?r(e):n(e))),_=o(((t,r,n)=>S(t,r,q,n))),j=(...r)=>(...n)=>{let e,s=true;for(let i=c(r)-1;i>-1;i--)s?(s=false,e=r[i](...n)):e=e===t?r[i]():r[i](e);return e},v=i(((t,r)=>r[t])),w=o(((t,r,n)=>n.slice(t,d(r)?r:a))),N=v(0);w(1,a);const E=i(((t,r)=>r.find(t))),O=t=>()=>t,q=t=>t,x=i(((t,r)=>r.split(t))),F=O(true),I=O(false),M=i(((t,r)=>z(((r,n)=>E((r=>t(n,r)),r)?r:C(n,r)),[],r)))(B),P=(t,r,n)=>c(r)?b(n)?t:j((e=>e in n?P(t,w(1,a,r),n[e]):t),N)(r):n,U=o(P);U(u),j(S(B(m),I,F),U(m));const W=i(((t,r)=>r.map(t))),{floor:$}=Math,k="0123456789abcdefghijklmnopqrstuvwxyz",D=A("String"),G=_(D,x("")),H=j((t=>Object.fromEntries(t)),W(((t,r)=>[t,r])),G);class J{is_str;delim;abc;abclen;c2pos;standard;setABC(t,r=""){if(this.is_str=D(t),this.delim=r,!j(y(c(n=t)),c,M,G)(n))throw new Error("Not all chars are unique!");var n;this.abc=t,this.abclen=c(t),this.standard=!!this.is_str&&k.startsWith(t),this.c2pos=H(t);}zip(t){const{abc:r,abclen:n,delim:e}=this;let s="",i=true;for(;t>0;)s=r[t%n]+(i?"":e)+s,t=$(t/n),i=false;return s||"0"}unzip(t){const{standard:r,abclen:n,c2pos:e,delim:s,is_str:i}=this;if("0"===t)return 0;if(r)return parseInt(t,n);const o=i?t:t.split(s),l=c(o);let u=0;for(let t=0;t<l;t++)u+=e[o[t]]*n**(l-t-1);return u}constructor(t,r){r?this.setABC(t,r):this.setABC(t||k+"ABCDEFGHIJKLMNOPQRSTUVWXYZ");}}const K=new J;K.setABC.bind(K);K.zip.bind(K);K.unzip.bind(K);

const rules = `
top flex grid overflow transform transition-duration max-height 100%
margin margin-top margin-left margin-bottom margin-right justify-content
border width height left border-radius background bottom position align-items
center bottom absolute relative float right opacity z-index min-width
min-height border-top border-bottom border-left border-right filter
font-family font-size font-weight none hidden auto display block inline inline-block
padding padding-top padding-bottom padding-left padding-right text-align
flex-direction gap column box-shadow rotate content text-decoration max-width
fixed color space-between overflow-x overflow-y background-size
`.replace(/\s+/g, ',').split(/[, ]/g).filter(Boolean);
const zipnum = new J();
const prepareCompressRule = () => { let i = 0; return () => `a${zipnum.zip(i++)}`; };
const getDics = (pepka) => {
    const compressRule = prepareCompressRule();
    const { compose, fromPairs, qmap, qreverse, toPairs } = pepka;
    const dic = compose(fromPairs, qmap((rule) => [rule, compressRule()]))(rules);
    return { dic, dicRev: compose(fromPairs, qmap(qreverse), toPairs)(dic) };
};

let compression = false;
const setCompression = (to) => compression = to;
const dics$1 = getDics({ compose: pepka.compose, fromPairs: pepka.fromPairs, qmap: pepka.qmap, qreverse: pepka.qreverse, toPairs: pepka.toPairs });
const analyseLine = (() => {
    const ruleRE = re.rule;
    const selectorRE = re.selector;
    const spreadRE = re.spread;
    const delimRE = re.delim;
    const mediaRE = re.media;
    const trailingColonRE = re.trailing_colon;
    const decompress = pepka.when(() => compression, (s) => dics$1.dicRev[s] || s);
    const getValue = (value) => {
        switch (value) {
            case 'undefined':
            case 'false':
            case '': return undefined;
            case 'null': return null;
            default: return isNaN(+value) ? value : +value;
        }
    };
    return (levels, line, names) => {
        let groups;
        switch (true) {
            case line == '{':
                levels.add(names);
                break;
            case line == '}':
                levels.pop();
                break;
            case (groups = spreadRE.exec(line)) !== null:
                const cls = levels.findClass(groups[1]);
                if (cls)
                    for (const name in cls.rules)
                        levels.merge(name, cls.rules[name]);
                break;
            case (groups = ruleRE.exec(line)) !== null:
                levels.merge(unescape(camelify(decompress(groups[1]))), pepka.when(isNaN, unescape, getValue(decompress(groups[3]))));
                break;
            case (groups = selectorRE.exec(line)) !== null:
                names.splice(0);
                names.push(...pepka.compose(pepka.qmap(pepka.replace(trailingColonRE, '$1')), pepka.ifElse(pepka.test(mediaRE), (l) => [l], pepka.split(delimRE)))(line));
                break;
        }
    };
})();

const errorString = 'fela-vue literal: unbalanced delimeter in functional expression !';
/** returns first and last indexes of entries themselves. */
const findEntries = pepka.curry(([start, end], str) => {
    let i, startI, str_len = str.length, delim_len = start.length, balance = 0, entries = [];
    for (i = 0; i < str_len; i++)
        switch (str.slice(i, i + delim_len)) {
            case start:
                i += delim_len - 1;
                if (balance == 0)
                    startI = i;
                balance++;
                break;
            case end:
                i += delim_len - 1;
                balance--;
                if (balance == 0)
                    entries.push([startI, i]);
                else if (balance < 0)
                    throw new Error(errorString);
        }
    return entries;
});
const injectExpressions = (line) => {
    const accum = [];
    let lastI = 0;
    for (let [from, to] of findEntries(['[', ']'], line)) {
        accum.push(line.slice(lastI, from), `\${${line
            .slice(from + 1, to)
            .replace(/(\W|^)\$([a-zA-Z_]+)\b/g, '$1$$ps.$2')
            .replace(/(\W|^)@(.+?)\b/g, '$1$t.$2')}}`);
        lastI = to + 1;
    }
    accum.push(line.slice(lastI));
    return accum.join('');
};
const intoExpression = pepka.compose(pepka.join('\n'), pepka.map(injectExpressions));
const createFunctions = (aug) => (lines) => {
    const out = [];
    let line, arrowI, selector, balance = 0, accum = [];
    for (line of lines) {
        if (balance > 0) {
            switch (line) {
                case '{':
                    balance++;
                    accum[accum.length - 1] += line;
                    break;
                case '}':
                    if (--balance == 1) {
                        if (aug) {
                            const gen = `($ps, $t) => css\`${intoExpression(accum)}\``;
                            out.push([selector, gen]); // only for internal aug stuff.
                        }
                        else {
                            const gen = new Function('$t,css,$ps', `return css\`
                ${intoExpression(accum)}
              \``);
                            out.push([selector, (props, t) => gen(t, css, props)]);
                        }
                        balance = 0;
                        accum.splice(0);
                    }
                    else {
                        accum[accum.length - 1] += line;
                    }
                    break;
                default:
                    accum.push(line);
            }
        }
        else {
            arrowI = line.indexOf('=>');
            if (~arrowI) {
                balance = 1;
                selector = line.slice(0, arrowI).trim().replace(/^\./, '');
            }
            else {
                out.push(line);
            }
        }
    }
    return out;
};

const parse = (() => {
    const delimiters = ['\n', '\r', ';'];
    const isDelimiter = (s) => delimiters.includes(s);
    const commentRE = re.comment;
    return (css, aug = false) => {
        const levels = new Levels();
        const names = []; // selector names, class names.
        return pepka.compose(() => levels.out, pepka.forEach((line) => {
            if (pepka.type(line) == 'Array')
                levels.merge(line[0], line[1]);
            else {
                if (line)
                    analyseLine(levels, line, names);
                if (levels.depth < 1)
                    throw new Error('lit-css parse error: unbalanced {} braces !');
            }
        }), createFunctions(aug), pepka.qfilter(pepka.complement(pepka.isEmpty)), pepka.qmap(pepka.trim), splitNonEscaped(delimiters), pepka.replace(/(\{|\})/g, (_, brace, offset, full) => {
            if (!isDelimiter(full[offset - 1]))
                brace = ';' + brace;
            if (!isDelimiter(full[offset + 1]))
                brace += ';';
            return brace;
        }), escape, pepka.replace(commentRE, ''))(css);
    };
})();

const classModRE = re.class_mod;
const notMark = '!';
const empty_str = '';
// TODO: modifiers reactivity ?..
const pickStyle = (style, name) => style[name] || style[camelify(name)];
const pickStyles = (getDefStyle, style, names, modifiers, context) => pepka.compose(pepka.qmap((name) => [
    name,
    pickStyle(style, name) || pickStyle(getDefStyle(), name) || emptyObject
]), pepka.qmap(pepka.last), pepka.qfilter((mods_and_name) => {
    if (pepka.length(mods_and_name) < 2)
        return true;
    const className = pepka.last(mods_and_name);
    let mod, invert, res;
    return pepka.all((mod_name) => {
        invert = pepka.head(mod_name) === notMark;
        if (invert)
            mod_name = pepka.tail(mod_name);
        mod = modifiers[mod_name];
        if (!mod)
            throw new Error(`[fela-vue] Class modifier with name ${mod_name} not found.`);
        res = mod(className, context);
        return invert ? !res : res;
    }, pepka.slice(0, -1, mods_and_name));
}), pepka.qmap(pepka.split(classModRE)), pepka.qfilter((s) => s !== empty_str), pepka.split(/[,\s\t]+/g))(names);
const addClassName = pepka.qassoc('className');
const addName = (name) => pepka.compose(pepka.when(pepka.always(name), addClassName(name)), pepka.when(pepka.eq(emptyObject), pepka.always({})) // Base emptyObject is frozen.
);
const getRules = (getDefStyle, style, propsOrRule, modifiers, classNames, context, name) => {
    if (!style)
        style = emptyObject;
    switch (typeof propsOrRule) {
        case types.f:
            // TODO: Better document them, the usecases?
            const an = addName(name);
            return [(props) => an(propsOrRule(props, context))];
        case types.o:
            return [addName(name)(propsOrRule)];
        case types.s:
            const rules = [];
            let combined_name = name || '';
            for (const [name, rule] of pickStyles(getDefStyle, style, propsOrRule, modifiers, context)) {
                if (classNames && name) {
                    combined_name += (pepka.length(combined_name) ? '-' : '') + name;
                    addName(combined_name)(rule);
                }
                rules.push(...getRules(getDefStyle, style, rule, modifiers, classNames, context, combined_name));
            }
            return rules;
        default:
            return [pepka.identity];
    }
};

// TODO: make it reactive by caching classes added by it.
const setClasses = function (sheet, root) {
    if (isBrowser)
        for (const tag in sheet) {
            const rules = sheet[tag];
            const simpleRules = [];
            for (const p in rules) {
                const rule = rules[p];
                if (pepka.type(rule) == 'Object') // p is a subselector.
                    this.setClasses(rule, document.querySelectorAll(tag + p));
                else // p is a rule
                    simpleRules.push([p, rule]);
            }
            if (simpleRules.length) {
                const renderClasses = this.renderClasses;
                const classes = renderClasses(null, pepka.fromPairs(simpleRules)).split(' ');
                (root || document.querySelectorAll(tag))
                    .forEach((el) => el.classList.add(...classes));
            }
        }
};

// TODO: make this inside of a ww.
const _css = (aug) => {
    return (strings, ...values) => {
        return parse(join(strings, values), aug);
    };
};
const css = _css(false);
const __specialcss = _css(true);

const mergeProps = (defaults, opts = {}) => pepka.compose(pepka.fromPairs, pepka.map(([k, v]) => {
    switch (pepka.type(v)) {
        case 'Array': return [k, [...v, ...(opts[k] || [])]];
        case 'Object': return [k, { ...v, ...(opts[k] || {}) }];
        default: return [k, opts[k] || v];
    }
}), pepka.toPairs)(defaults);
const defaultOpts = {
    method: 'f',
    defStyles: undefined,
    modifiers: {},
    plugins: [],
    enhancers: [],
    preset: { unit: [] },
    ssr: false,
    classNames: false
};
class Renderer {
    renderer;
    _mixin;
    renderClasses;
    /** Vue Composition API endpoint. */
    styl;
    /** @returns Vue Options API mixin. */
    get mixin() {
        return Object.freeze(this._mixin);
    }
    /** @returns Entire css for SSR proposes. */
    get style() {
        return felaDom.renderToMarkup(this.renderer);
    }
    /** Sets classes to DOM elements what match. Just like CSS. */
    setClasses = setClasses;
    constructor(opts = {}) {
        const { method, ssr, preset, plugins, enhancers, classNames, ...miscRenderOpts } = mergeProps(defaultOpts, opts);
        const presetConfig = { ...defaultOpts.preset, ...(preset || {}) };
        const thisRenderer = this;
        // Fela renderer creation. 
        this.renderer = fela.createRenderer({
            ...miscRenderOpts,
            enhancers,
            plugins: preparePlugins([
                unit,
                embedded,
                fallback,
                ...plugins
            ], { 0: presetConfig.unit })
        });
        const { renderer } = this;
        // Default styles.
        const fdef = opts.defStyles;
        let fdefKey, fdefValue;
        switch (typeof fdef) {
            case types.o:
                [fdefKey, fdefValue] = [fdef.key, fdef.value];
                break;
            case types.f:
                [fdefKey, fdefValue] = ['fdef', fdef];
                break;
        }
        // Fela mounting.
        if (isBrowser)
            if (ssr)
                felaDom.rehydrate(renderer);
            else
                felaDom.render(renderer);
        this.renderClasses = (stylesheet, propsOrRule, props = emptyObject, modifiers) => {
            const rules = getRules(pepka.once(() => fdefValue ? fdefValue(this) : emptyObject), stylesheet, propsOrRule, modifiers ? pepka.mergeShallow(opts.modifiers, modifiers) : opts.modifiers, classNames, props);
            return renderer.renderRule(fela.combineRules(...rules), props);
        };
        // Should be bound to Renderer.
        this.styl = (stylesheet, modifiers) => (propsOrRule, props, submodifiers) => this.renderClasses(stylesheet, propsOrRule, props, submodifiers ? pepka.mergeShallow(modifiers, submodifiers) : modifiers);
        // Mixin creation.
        this._mixin = pepka.qfilter(pepka.identity, {
            methods: {
                /** propsOrRule: any, props?: AnyObject */
                [method]: function (propsOrRule, props, submodifiers) {
                    return thisRenderer.renderClasses
                        .call(this, this.style, propsOrRule, props, submodifiers
                        ? pepka.mergeShallow(opts.modifiers, submodifiers)
                        : 'styleMods' in this && this.styleMods);
                }
            },
            computed: fdef && {
                [fdefKey]() {
                    return fdefValue(this);
                }
            }
        });
    }
}

class SvelteRenderer extends Renderer {
    f;
    fdef;
    getCSS() {
        return (rules) => {
            const context = { style: rules, fdef: this.fdef };
            return (className, attrs) => this.f.call(context, className, attrs);
        };
    }
    getLiteralCSS() {
        const rulz = this.getCSS();
        return (...template) => rulz(css(...template));
    }
    constructor(opts = {}) {
        super(opts);
        const mixin = this.mixin;
        this.f = mixin.methods.f;
        this.fdef = isFunction(opts.defStyles)
            ? mixin.computed.fdef
            : opts.defStyles && mixin.computed[opts.defStyles.key];
    }
}

const sc = ';';
const sp = ' ';
const prepareCompressRules = (dics, pepka) => {
    const { compose, replace, trim } = pepka;
    return compose(replace(re.trailingSeps, '$2'), replace(re.repeatingSeps, (s) => s.includes(sc) ? sc : sp), replace(re.trailing_ws, '$1'), replace(re.rule_free, (s, trailing, k, v) => v
        ? trailing +
            (k && v
                ? `${trim(dics.dic[k] || k)}:${trim(dics.dic[v] || v)};`
                : trim(k ? s.replace(k, dics.dic[k] || k)
                    : v ? s.replace(k, dics.dic[v] || v)
                        : s))
        : ''), replace(re.comment, ''));
};
let dics = null;
const rollupCSSCompression = function () {
    return {
        name: 'fela-vue-compression',
        async transform(code) {
            const pepka = await import('pepka');
            const { compose, take, replace } = pepka;
            if (!dics)
                dics = getDics(pepka);
            const compressRules = prepareCompressRules(dics, pepka);
            let res = '';
            try {
                res = code.replace(re.tliterals, compose((a) => `css\`${compressRules(a)}\``, replace(re.interp, replace(re.eol, ' ')), take(1)));
            }
            catch (e) {
                console.warn(e);
            }
            return { code: res || code, map: null };
        }
    };
};

exports.Renderer = Renderer;
exports.SvelteRenderer = SvelteRenderer;
exports.__specialcss = __specialcss;
exports.css = css;
exports.rollupCSSCompression = rollupCSSCompression;
exports.setCompression = setCompression;

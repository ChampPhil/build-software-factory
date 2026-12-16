#!/usr/bin/env node
import { createRequire as __bsfCreateRequire } from 'node:module';
const require = __bsfCreateRequire(import.meta.url);
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __require = /* @__PURE__ */ ((x) => typeof require !== "undefined" ? require : typeof Proxy !== "undefined" ? new Proxy(x, {
  get: (a, b) => (typeof require !== "undefined" ? require : a)[b]
}) : x)(function(x) {
  if (typeof require !== "undefined") return require.apply(this, arguments);
  throw Error('Dynamic require of "' + x + '" is not supported');
});
var __commonJS = (cb, mod) => function __require2() {
  try {
    return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
  } catch (e) {
    throw mod = 0, e;
  }
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// ../node_modules/ajv/dist/compile/codegen/code.js
var require_code = __commonJS({
  "../node_modules/ajv/dist/compile/codegen/code.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.regexpCode = exports.getEsmExportName = exports.getProperty = exports.safeStringify = exports.stringify = exports.strConcat = exports.addCodeArg = exports.str = exports._ = exports.nil = exports._Code = exports.Name = exports.IDENTIFIER = exports._CodeOrName = void 0;
    var _CodeOrName = class {
    };
    exports._CodeOrName = _CodeOrName;
    exports.IDENTIFIER = /^[a-z$_][a-z$_0-9]*$/i;
    var Name = class extends _CodeOrName {
      constructor(s) {
        super();
        if (!exports.IDENTIFIER.test(s))
          throw new Error("CodeGen: name must be a valid identifier");
        this.str = s;
      }
      toString() {
        return this.str;
      }
      emptyStr() {
        return false;
      }
      get names() {
        return { [this.str]: 1 };
      }
    };
    exports.Name = Name;
    var _Code = class extends _CodeOrName {
      constructor(code) {
        super();
        this._items = typeof code === "string" ? [code] : code;
      }
      toString() {
        return this.str;
      }
      emptyStr() {
        if (this._items.length > 1)
          return false;
        const item = this._items[0];
        return item === "" || item === '""';
      }
      get str() {
        var _a;
        return (_a = this._str) !== null && _a !== void 0 ? _a : this._str = this._items.reduce((s, c) => `${s}${c}`, "");
      }
      get names() {
        var _a;
        return (_a = this._names) !== null && _a !== void 0 ? _a : this._names = this._items.reduce((names, c) => {
          if (c instanceof Name)
            names[c.str] = (names[c.str] || 0) + 1;
          return names;
        }, {});
      }
    };
    exports._Code = _Code;
    exports.nil = new _Code("");
    function _(strs, ...args) {
      const code = [strs[0]];
      let i = 0;
      while (i < args.length) {
        addCodeArg(code, args[i]);
        code.push(strs[++i]);
      }
      return new _Code(code);
    }
    exports._ = _;
    var plus = new _Code("+");
    function str(strs, ...args) {
      const expr = [safeStringify(strs[0])];
      let i = 0;
      while (i < args.length) {
        expr.push(plus);
        addCodeArg(expr, args[i]);
        expr.push(plus, safeStringify(strs[++i]));
      }
      optimize(expr);
      return new _Code(expr);
    }
    exports.str = str;
    function addCodeArg(code, arg) {
      if (arg instanceof _Code)
        code.push(...arg._items);
      else if (arg instanceof Name)
        code.push(arg);
      else
        code.push(interpolate(arg));
    }
    exports.addCodeArg = addCodeArg;
    function optimize(expr) {
      let i = 1;
      while (i < expr.length - 1) {
        if (expr[i] === plus) {
          const res = mergeExprItems(expr[i - 1], expr[i + 1]);
          if (res !== void 0) {
            expr.splice(i - 1, 3, res);
            continue;
          }
          expr[i++] = "+";
        }
        i++;
      }
    }
    function mergeExprItems(a, b) {
      if (b === '""')
        return a;
      if (a === '""')
        return b;
      if (typeof a == "string") {
        if (b instanceof Name || a[a.length - 1] !== '"')
          return;
        if (typeof b != "string")
          return `${a.slice(0, -1)}${b}"`;
        if (b[0] === '"')
          return a.slice(0, -1) + b.slice(1);
        return;
      }
      if (typeof b == "string" && b[0] === '"' && !(a instanceof Name))
        return `"${a}${b.slice(1)}`;
      return;
    }
    function strConcat(c1, c2) {
      return c2.emptyStr() ? c1 : c1.emptyStr() ? c2 : str`${c1}${c2}`;
    }
    exports.strConcat = strConcat;
    function interpolate(x) {
      return typeof x == "number" || typeof x == "boolean" || x === null ? x : safeStringify(Array.isArray(x) ? x.join(",") : x);
    }
    function stringify(x) {
      return new _Code(safeStringify(x));
    }
    exports.stringify = stringify;
    function safeStringify(x) {
      return JSON.stringify(x).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
    }
    exports.safeStringify = safeStringify;
    function getProperty(key) {
      return typeof key == "string" && exports.IDENTIFIER.test(key) ? new _Code(`.${key}`) : _`[${key}]`;
    }
    exports.getProperty = getProperty;
    function getEsmExportName(key) {
      if (typeof key == "string" && exports.IDENTIFIER.test(key)) {
        return new _Code(`${key}`);
      }
      throw new Error(`CodeGen: invalid export name: ${key}, use explicit $id name mapping`);
    }
    exports.getEsmExportName = getEsmExportName;
    function regexpCode(rx) {
      return new _Code(rx.toString());
    }
    exports.regexpCode = regexpCode;
  }
});

// ../node_modules/ajv/dist/compile/codegen/scope.js
var require_scope = __commonJS({
  "../node_modules/ajv/dist/compile/codegen/scope.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.ValueScope = exports.ValueScopeName = exports.Scope = exports.varKinds = exports.UsedValueState = void 0;
    var code_1 = require_code();
    var ValueError = class extends Error {
      constructor(name) {
        super(`CodeGen: "code" for ${name} not defined`);
        this.value = name.value;
      }
    };
    var UsedValueState;
    (function(UsedValueState2) {
      UsedValueState2[UsedValueState2["Started"] = 0] = "Started";
      UsedValueState2[UsedValueState2["Completed"] = 1] = "Completed";
    })(UsedValueState || (exports.UsedValueState = UsedValueState = {}));
    exports.varKinds = {
      const: new code_1.Name("const"),
      let: new code_1.Name("let"),
      var: new code_1.Name("var")
    };
    var Scope = class {
      constructor({ prefixes, parent } = {}) {
        this._names = {};
        this._prefixes = prefixes;
        this._parent = parent;
      }
      toName(nameOrPrefix) {
        return nameOrPrefix instanceof code_1.Name ? nameOrPrefix : this.name(nameOrPrefix);
      }
      name(prefix2) {
        return new code_1.Name(this._newName(prefix2));
      }
      _newName(prefix2) {
        const ng = this._names[prefix2] || this._nameGroup(prefix2);
        return `${prefix2}${ng.index++}`;
      }
      _nameGroup(prefix2) {
        var _a, _b;
        if (((_b = (_a = this._parent) === null || _a === void 0 ? void 0 : _a._prefixes) === null || _b === void 0 ? void 0 : _b.has(prefix2)) || this._prefixes && !this._prefixes.has(prefix2)) {
          throw new Error(`CodeGen: prefix "${prefix2}" is not allowed in this scope`);
        }
        return this._names[prefix2] = { prefix: prefix2, index: 0 };
      }
    };
    exports.Scope = Scope;
    var ValueScopeName = class extends code_1.Name {
      constructor(prefix2, nameStr) {
        super(nameStr);
        this.prefix = prefix2;
      }
      setValue(value, { property, itemIndex }) {
        this.value = value;
        this.scopePath = (0, code_1._)`.${new code_1.Name(property)}[${itemIndex}]`;
      }
    };
    exports.ValueScopeName = ValueScopeName;
    var line = (0, code_1._)`\n`;
    var ValueScope = class extends Scope {
      constructor(opts) {
        super(opts);
        this._values = {};
        this._scope = opts.scope;
        this.opts = { ...opts, _n: opts.lines ? line : code_1.nil };
      }
      get() {
        return this._scope;
      }
      name(prefix2) {
        return new ValueScopeName(prefix2, this._newName(prefix2));
      }
      value(nameOrPrefix, value) {
        var _a;
        if (value.ref === void 0)
          throw new Error("CodeGen: ref must be passed in value");
        const name = this.toName(nameOrPrefix);
        const { prefix: prefix2 } = name;
        const valueKey = (_a = value.key) !== null && _a !== void 0 ? _a : value.ref;
        let vs = this._values[prefix2];
        if (vs) {
          const _name = vs.get(valueKey);
          if (_name)
            return _name;
        } else {
          vs = this._values[prefix2] = /* @__PURE__ */ new Map();
        }
        vs.set(valueKey, name);
        const s = this._scope[prefix2] || (this._scope[prefix2] = []);
        const itemIndex = s.length;
        s[itemIndex] = value.ref;
        name.setValue(value, { property: prefix2, itemIndex });
        return name;
      }
      getValue(prefix2, keyOrRef) {
        const vs = this._values[prefix2];
        if (!vs)
          return;
        return vs.get(keyOrRef);
      }
      scopeRefs(scopeName, values = this._values) {
        return this._reduceValues(values, (name) => {
          if (name.scopePath === void 0)
            throw new Error(`CodeGen: name "${name}" has no value`);
          return (0, code_1._)`${scopeName}${name.scopePath}`;
        });
      }
      scopeCode(values = this._values, usedValues, getCode) {
        return this._reduceValues(values, (name) => {
          if (name.value === void 0)
            throw new Error(`CodeGen: name "${name}" has no value`);
          return name.value.code;
        }, usedValues, getCode);
      }
      _reduceValues(values, valueCode, usedValues = {}, getCode) {
        let code = code_1.nil;
        for (const prefix2 in values) {
          const vs = values[prefix2];
          if (!vs)
            continue;
          const nameSet = usedValues[prefix2] = usedValues[prefix2] || /* @__PURE__ */ new Map();
          vs.forEach((name) => {
            if (nameSet.has(name))
              return;
            nameSet.set(name, UsedValueState.Started);
            let c = valueCode(name);
            if (c) {
              const def = this.opts.es5 ? exports.varKinds.var : exports.varKinds.const;
              code = (0, code_1._)`${code}${def} ${name} = ${c};${this.opts._n}`;
            } else if (c = getCode === null || getCode === void 0 ? void 0 : getCode(name)) {
              code = (0, code_1._)`${code}${c}${this.opts._n}`;
            } else {
              throw new ValueError(name);
            }
            nameSet.set(name, UsedValueState.Completed);
          });
        }
        return code;
      }
    };
    exports.ValueScope = ValueScope;
  }
});

// ../node_modules/ajv/dist/compile/codegen/index.js
var require_codegen = __commonJS({
  "../node_modules/ajv/dist/compile/codegen/index.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.or = exports.and = exports.not = exports.CodeGen = exports.operators = exports.varKinds = exports.ValueScopeName = exports.ValueScope = exports.Scope = exports.Name = exports.regexpCode = exports.stringify = exports.getProperty = exports.nil = exports.strConcat = exports.str = exports._ = void 0;
    var code_1 = require_code();
    var scope_1 = require_scope();
    var code_2 = require_code();
    Object.defineProperty(exports, "_", { enumerable: true, get: function() {
      return code_2._;
    } });
    Object.defineProperty(exports, "str", { enumerable: true, get: function() {
      return code_2.str;
    } });
    Object.defineProperty(exports, "strConcat", { enumerable: true, get: function() {
      return code_2.strConcat;
    } });
    Object.defineProperty(exports, "nil", { enumerable: true, get: function() {
      return code_2.nil;
    } });
    Object.defineProperty(exports, "getProperty", { enumerable: true, get: function() {
      return code_2.getProperty;
    } });
    Object.defineProperty(exports, "stringify", { enumerable: true, get: function() {
      return code_2.stringify;
    } });
    Object.defineProperty(exports, "regexpCode", { enumerable: true, get: function() {
      return code_2.regexpCode;
    } });
    Object.defineProperty(exports, "Name", { enumerable: true, get: function() {
      return code_2.Name;
    } });
    var scope_2 = require_scope();
    Object.defineProperty(exports, "Scope", { enumerable: true, get: function() {
      return scope_2.Scope;
    } });
    Object.defineProperty(exports, "ValueScope", { enumerable: true, get: function() {
      return scope_2.ValueScope;
    } });
    Object.defineProperty(exports, "ValueScopeName", { enumerable: true, get: function() {
      return scope_2.ValueScopeName;
    } });
    Object.defineProperty(exports, "varKinds", { enumerable: true, get: function() {
      return scope_2.varKinds;
    } });
    exports.operators = {
      GT: new code_1._Code(">"),
      GTE: new code_1._Code(">="),
      LT: new code_1._Code("<"),
      LTE: new code_1._Code("<="),
      EQ: new code_1._Code("==="),
      NEQ: new code_1._Code("!=="),
      NOT: new code_1._Code("!"),
      OR: new code_1._Code("||"),
      AND: new code_1._Code("&&"),
      ADD: new code_1._Code("+")
    };
    var Node = class {
      optimizeNodes() {
        return this;
      }
      optimizeNames(_names, _constants) {
        return this;
      }
    };
    var Def = class extends Node {
      constructor(varKind, name, rhs) {
        super();
        this.varKind = varKind;
        this.name = name;
        this.rhs = rhs;
      }
      render({ es5, _n }) {
        const varKind = es5 ? scope_1.varKinds.var : this.varKind;
        const rhs = this.rhs === void 0 ? "" : ` = ${this.rhs}`;
        return `${varKind} ${this.name}${rhs};` + _n;
      }
      optimizeNames(names, constants) {
        if (!names[this.name.str])
          return;
        if (this.rhs)
          this.rhs = optimizeExpr(this.rhs, names, constants);
        return this;
      }
      get names() {
        return this.rhs instanceof code_1._CodeOrName ? this.rhs.names : {};
      }
    };
    var Assign = class extends Node {
      constructor(lhs, rhs, sideEffects) {
        super();
        this.lhs = lhs;
        this.rhs = rhs;
        this.sideEffects = sideEffects;
      }
      render({ _n }) {
        return `${this.lhs} = ${this.rhs};` + _n;
      }
      optimizeNames(names, constants) {
        if (this.lhs instanceof code_1.Name && !names[this.lhs.str] && !this.sideEffects)
          return;
        this.rhs = optimizeExpr(this.rhs, names, constants);
        return this;
      }
      get names() {
        const names = this.lhs instanceof code_1.Name ? {} : { ...this.lhs.names };
        return addExprNames(names, this.rhs);
      }
    };
    var AssignOp = class extends Assign {
      constructor(lhs, op, rhs, sideEffects) {
        super(lhs, rhs, sideEffects);
        this.op = op;
      }
      render({ _n }) {
        return `${this.lhs} ${this.op}= ${this.rhs};` + _n;
      }
    };
    var Label = class extends Node {
      constructor(label) {
        super();
        this.label = label;
        this.names = {};
      }
      render({ _n }) {
        return `${this.label}:` + _n;
      }
    };
    var Break = class extends Node {
      constructor(label) {
        super();
        this.label = label;
        this.names = {};
      }
      render({ _n }) {
        const label = this.label ? ` ${this.label}` : "";
        return `break${label};` + _n;
      }
    };
    var Throw = class extends Node {
      constructor(error) {
        super();
        this.error = error;
      }
      render({ _n }) {
        return `throw ${this.error};` + _n;
      }
      get names() {
        return this.error.names;
      }
    };
    var AnyCode = class extends Node {
      constructor(code) {
        super();
        this.code = code;
      }
      render({ _n }) {
        return `${this.code};` + _n;
      }
      optimizeNodes() {
        return `${this.code}` ? this : void 0;
      }
      optimizeNames(names, constants) {
        this.code = optimizeExpr(this.code, names, constants);
        return this;
      }
      get names() {
        return this.code instanceof code_1._CodeOrName ? this.code.names : {};
      }
    };
    var ParentNode = class extends Node {
      constructor(nodes = []) {
        super();
        this.nodes = nodes;
      }
      render(opts) {
        return this.nodes.reduce((code, n) => code + n.render(opts), "");
      }
      optimizeNodes() {
        const { nodes } = this;
        let i = nodes.length;
        while (i--) {
          const n = nodes[i].optimizeNodes();
          if (Array.isArray(n))
            nodes.splice(i, 1, ...n);
          else if (n)
            nodes[i] = n;
          else
            nodes.splice(i, 1);
        }
        return nodes.length > 0 ? this : void 0;
      }
      optimizeNames(names, constants) {
        const { nodes } = this;
        let i = nodes.length;
        while (i--) {
          const n = nodes[i];
          if (n.optimizeNames(names, constants))
            continue;
          subtractNames(names, n.names);
          nodes.splice(i, 1);
        }
        return nodes.length > 0 ? this : void 0;
      }
      get names() {
        return this.nodes.reduce((names, n) => addNames(names, n.names), {});
      }
    };
    var BlockNode = class extends ParentNode {
      render(opts) {
        return "{" + opts._n + super.render(opts) + "}" + opts._n;
      }
    };
    var Root = class extends ParentNode {
    };
    var Else = class extends BlockNode {
    };
    Else.kind = "else";
    var If = class _If extends BlockNode {
      constructor(condition, nodes) {
        super(nodes);
        this.condition = condition;
      }
      render(opts) {
        let code = `if(${this.condition})` + super.render(opts);
        if (this.else)
          code += "else " + this.else.render(opts);
        return code;
      }
      optimizeNodes() {
        super.optimizeNodes();
        const cond = this.condition;
        if (cond === true)
          return this.nodes;
        let e = this.else;
        if (e) {
          const ns = e.optimizeNodes();
          e = this.else = Array.isArray(ns) ? new Else(ns) : ns;
        }
        if (e) {
          if (cond === false)
            return e instanceof _If ? e : e.nodes;
          if (this.nodes.length)
            return this;
          return new _If(not(cond), e instanceof _If ? [e] : e.nodes);
        }
        if (cond === false || !this.nodes.length)
          return void 0;
        return this;
      }
      optimizeNames(names, constants) {
        var _a;
        this.else = (_a = this.else) === null || _a === void 0 ? void 0 : _a.optimizeNames(names, constants);
        if (!(super.optimizeNames(names, constants) || this.else))
          return;
        this.condition = optimizeExpr(this.condition, names, constants);
        return this;
      }
      get names() {
        const names = super.names;
        addExprNames(names, this.condition);
        if (this.else)
          addNames(names, this.else.names);
        return names;
      }
    };
    If.kind = "if";
    var For = class extends BlockNode {
    };
    For.kind = "for";
    var ForLoop = class extends For {
      constructor(iteration) {
        super();
        this.iteration = iteration;
      }
      render(opts) {
        return `for(${this.iteration})` + super.render(opts);
      }
      optimizeNames(names, constants) {
        if (!super.optimizeNames(names, constants))
          return;
        this.iteration = optimizeExpr(this.iteration, names, constants);
        return this;
      }
      get names() {
        return addNames(super.names, this.iteration.names);
      }
    };
    var ForRange = class extends For {
      constructor(varKind, name, from, to) {
        super();
        this.varKind = varKind;
        this.name = name;
        this.from = from;
        this.to = to;
      }
      render(opts) {
        const varKind = opts.es5 ? scope_1.varKinds.var : this.varKind;
        const { name, from, to } = this;
        return `for(${varKind} ${name}=${from}; ${name}<${to}; ${name}++)` + super.render(opts);
      }
      get names() {
        const names = addExprNames(super.names, this.from);
        return addExprNames(names, this.to);
      }
    };
    var ForIter = class extends For {
      constructor(loop, varKind, name, iterable) {
        super();
        this.loop = loop;
        this.varKind = varKind;
        this.name = name;
        this.iterable = iterable;
      }
      render(opts) {
        return `for(${this.varKind} ${this.name} ${this.loop} ${this.iterable})` + super.render(opts);
      }
      optimizeNames(names, constants) {
        if (!super.optimizeNames(names, constants))
          return;
        this.iterable = optimizeExpr(this.iterable, names, constants);
        return this;
      }
      get names() {
        return addNames(super.names, this.iterable.names);
      }
    };
    var Func = class extends BlockNode {
      constructor(name, args, async) {
        super();
        this.name = name;
        this.args = args;
        this.async = async;
      }
      render(opts) {
        const _async = this.async ? "async " : "";
        return `${_async}function ${this.name}(${this.args})` + super.render(opts);
      }
    };
    Func.kind = "func";
    var Return = class extends ParentNode {
      render(opts) {
        return "return " + super.render(opts);
      }
    };
    Return.kind = "return";
    var Try = class extends BlockNode {
      render(opts) {
        let code = "try" + super.render(opts);
        if (this.catch)
          code += this.catch.render(opts);
        if (this.finally)
          code += this.finally.render(opts);
        return code;
      }
      optimizeNodes() {
        var _a, _b;
        super.optimizeNodes();
        (_a = this.catch) === null || _a === void 0 ? void 0 : _a.optimizeNodes();
        (_b = this.finally) === null || _b === void 0 ? void 0 : _b.optimizeNodes();
        return this;
      }
      optimizeNames(names, constants) {
        var _a, _b;
        super.optimizeNames(names, constants);
        (_a = this.catch) === null || _a === void 0 ? void 0 : _a.optimizeNames(names, constants);
        (_b = this.finally) === null || _b === void 0 ? void 0 : _b.optimizeNames(names, constants);
        return this;
      }
      get names() {
        const names = super.names;
        if (this.catch)
          addNames(names, this.catch.names);
        if (this.finally)
          addNames(names, this.finally.names);
        return names;
      }
    };
    var Catch = class extends BlockNode {
      constructor(error) {
        super();
        this.error = error;
      }
      render(opts) {
        return `catch(${this.error})` + super.render(opts);
      }
    };
    Catch.kind = "catch";
    var Finally = class extends BlockNode {
      render(opts) {
        return "finally" + super.render(opts);
      }
    };
    Finally.kind = "finally";
    var CodeGen = class {
      constructor(extScope, opts = {}) {
        this._values = {};
        this._blockStarts = [];
        this._constants = {};
        this.opts = { ...opts, _n: opts.lines ? "\n" : "" };
        this._extScope = extScope;
        this._scope = new scope_1.Scope({ parent: extScope });
        this._nodes = [new Root()];
      }
      toString() {
        return this._root.render(this.opts);
      }
      // returns unique name in the internal scope
      name(prefix2) {
        return this._scope.name(prefix2);
      }
      // reserves unique name in the external scope
      scopeName(prefix2) {
        return this._extScope.name(prefix2);
      }
      // reserves unique name in the external scope and assigns value to it
      scopeValue(prefixOrName, value) {
        const name = this._extScope.value(prefixOrName, value);
        const vs = this._values[name.prefix] || (this._values[name.prefix] = /* @__PURE__ */ new Set());
        vs.add(name);
        return name;
      }
      getScopeValue(prefix2, keyOrRef) {
        return this._extScope.getValue(prefix2, keyOrRef);
      }
      // return code that assigns values in the external scope to the names that are used internally
      // (same names that were returned by gen.scopeName or gen.scopeValue)
      scopeRefs(scopeName) {
        return this._extScope.scopeRefs(scopeName, this._values);
      }
      scopeCode() {
        return this._extScope.scopeCode(this._values);
      }
      _def(varKind, nameOrPrefix, rhs, constant) {
        const name = this._scope.toName(nameOrPrefix);
        if (rhs !== void 0 && constant)
          this._constants[name.str] = rhs;
        this._leafNode(new Def(varKind, name, rhs));
        return name;
      }
      // `const` declaration (`var` in es5 mode)
      const(nameOrPrefix, rhs, _constant) {
        return this._def(scope_1.varKinds.const, nameOrPrefix, rhs, _constant);
      }
      // `let` declaration with optional assignment (`var` in es5 mode)
      let(nameOrPrefix, rhs, _constant) {
        return this._def(scope_1.varKinds.let, nameOrPrefix, rhs, _constant);
      }
      // `var` declaration with optional assignment
      var(nameOrPrefix, rhs, _constant) {
        return this._def(scope_1.varKinds.var, nameOrPrefix, rhs, _constant);
      }
      // assignment code
      assign(lhs, rhs, sideEffects) {
        return this._leafNode(new Assign(lhs, rhs, sideEffects));
      }
      // `+=` code
      add(lhs, rhs) {
        return this._leafNode(new AssignOp(lhs, exports.operators.ADD, rhs));
      }
      // appends passed SafeExpr to code or executes Block
      code(c) {
        if (typeof c == "function")
          c();
        else if (c !== code_1.nil)
          this._leafNode(new AnyCode(c));
        return this;
      }
      // returns code for object literal for the passed argument list of key-value pairs
      object(...keyValues) {
        const code = ["{"];
        for (const [key, value] of keyValues) {
          if (code.length > 1)
            code.push(",");
          code.push(key);
          if (key !== value || this.opts.es5) {
            code.push(":");
            (0, code_1.addCodeArg)(code, value);
          }
        }
        code.push("}");
        return new code_1._Code(code);
      }
      // `if` clause (or statement if `thenBody` and, optionally, `elseBody` are passed)
      if(condition, thenBody, elseBody) {
        this._blockNode(new If(condition));
        if (thenBody && elseBody) {
          this.code(thenBody).else().code(elseBody).endIf();
        } else if (thenBody) {
          this.code(thenBody).endIf();
        } else if (elseBody) {
          throw new Error('CodeGen: "else" body without "then" body');
        }
        return this;
      }
      // `else if` clause - invalid without `if` or after `else` clauses
      elseIf(condition) {
        return this._elseNode(new If(condition));
      }
      // `else` clause - only valid after `if` or `else if` clauses
      else() {
        return this._elseNode(new Else());
      }
      // end `if` statement (needed if gen.if was used only with condition)
      endIf() {
        return this._endBlockNode(If, Else);
      }
      _for(node, forBody) {
        this._blockNode(node);
        if (forBody)
          this.code(forBody).endFor();
        return this;
      }
      // a generic `for` clause (or statement if `forBody` is passed)
      for(iteration, forBody) {
        return this._for(new ForLoop(iteration), forBody);
      }
      // `for` statement for a range of values
      forRange(nameOrPrefix, from, to, forBody, varKind = this.opts.es5 ? scope_1.varKinds.var : scope_1.varKinds.let) {
        const name = this._scope.toName(nameOrPrefix);
        return this._for(new ForRange(varKind, name, from, to), () => forBody(name));
      }
      // `for-of` statement (in es5 mode replace with a normal for loop)
      forOf(nameOrPrefix, iterable, forBody, varKind = scope_1.varKinds.const) {
        const name = this._scope.toName(nameOrPrefix);
        if (this.opts.es5) {
          const arr = iterable instanceof code_1.Name ? iterable : this.var("_arr", iterable);
          return this.forRange("_i", 0, (0, code_1._)`${arr}.length`, (i) => {
            this.var(name, (0, code_1._)`${arr}[${i}]`);
            forBody(name);
          });
        }
        return this._for(new ForIter("of", varKind, name, iterable), () => forBody(name));
      }
      // `for-in` statement.
      // With option `ownProperties` replaced with a `for-of` loop for object keys
      forIn(nameOrPrefix, obj, forBody, varKind = this.opts.es5 ? scope_1.varKinds.var : scope_1.varKinds.const) {
        if (this.opts.ownProperties) {
          return this.forOf(nameOrPrefix, (0, code_1._)`Object.keys(${obj})`, forBody);
        }
        const name = this._scope.toName(nameOrPrefix);
        return this._for(new ForIter("in", varKind, name, obj), () => forBody(name));
      }
      // end `for` loop
      endFor() {
        return this._endBlockNode(For);
      }
      // `label` statement
      label(label) {
        return this._leafNode(new Label(label));
      }
      // `break` statement
      break(label) {
        return this._leafNode(new Break(label));
      }
      // `return` statement
      return(value) {
        const node = new Return();
        this._blockNode(node);
        this.code(value);
        if (node.nodes.length !== 1)
          throw new Error('CodeGen: "return" should have one node');
        return this._endBlockNode(Return);
      }
      // `try` statement
      try(tryBody, catchCode, finallyCode) {
        if (!catchCode && !finallyCode)
          throw new Error('CodeGen: "try" without "catch" and "finally"');
        const node = new Try();
        this._blockNode(node);
        this.code(tryBody);
        if (catchCode) {
          const error = this.name("e");
          this._currNode = node.catch = new Catch(error);
          catchCode(error);
        }
        if (finallyCode) {
          this._currNode = node.finally = new Finally();
          this.code(finallyCode);
        }
        return this._endBlockNode(Catch, Finally);
      }
      // `throw` statement
      throw(error) {
        return this._leafNode(new Throw(error));
      }
      // start self-balancing block
      block(body, nodeCount) {
        this._blockStarts.push(this._nodes.length);
        if (body)
          this.code(body).endBlock(nodeCount);
        return this;
      }
      // end the current self-balancing block
      endBlock(nodeCount) {
        const len = this._blockStarts.pop();
        if (len === void 0)
          throw new Error("CodeGen: not in self-balancing block");
        const toClose = this._nodes.length - len;
        if (toClose < 0 || nodeCount !== void 0 && toClose !== nodeCount) {
          throw new Error(`CodeGen: wrong number of nodes: ${toClose} vs ${nodeCount} expected`);
        }
        this._nodes.length = len;
        return this;
      }
      // `function` heading (or definition if funcBody is passed)
      func(name, args = code_1.nil, async, funcBody) {
        this._blockNode(new Func(name, args, async));
        if (funcBody)
          this.code(funcBody).endFunc();
        return this;
      }
      // end function definition
      endFunc() {
        return this._endBlockNode(Func);
      }
      optimize(n = 1) {
        while (n-- > 0) {
          this._root.optimizeNodes();
          this._root.optimizeNames(this._root.names, this._constants);
        }
      }
      _leafNode(node) {
        this._currNode.nodes.push(node);
        return this;
      }
      _blockNode(node) {
        this._currNode.nodes.push(node);
        this._nodes.push(node);
      }
      _endBlockNode(N1, N2) {
        const n = this._currNode;
        if (n instanceof N1 || N2 && n instanceof N2) {
          this._nodes.pop();
          return this;
        }
        throw new Error(`CodeGen: not in block "${N2 ? `${N1.kind}/${N2.kind}` : N1.kind}"`);
      }
      _elseNode(node) {
        const n = this._currNode;
        if (!(n instanceof If)) {
          throw new Error('CodeGen: "else" without "if"');
        }
        this._currNode = n.else = node;
        return this;
      }
      get _root() {
        return this._nodes[0];
      }
      get _currNode() {
        const ns = this._nodes;
        return ns[ns.length - 1];
      }
      set _currNode(node) {
        const ns = this._nodes;
        ns[ns.length - 1] = node;
      }
    };
    exports.CodeGen = CodeGen;
    function addNames(names, from) {
      for (const n in from)
        names[n] = (names[n] || 0) + (from[n] || 0);
      return names;
    }
    function addExprNames(names, from) {
      return from instanceof code_1._CodeOrName ? addNames(names, from.names) : names;
    }
    function optimizeExpr(expr, names, constants) {
      if (expr instanceof code_1.Name)
        return replaceName(expr);
      if (!canOptimize(expr))
        return expr;
      return new code_1._Code(expr._items.reduce((items, c) => {
        if (c instanceof code_1.Name)
          c = replaceName(c);
        if (c instanceof code_1._Code)
          items.push(...c._items);
        else
          items.push(c);
        return items;
      }, []));
      function replaceName(n) {
        const c = constants[n.str];
        if (c === void 0 || names[n.str] !== 1)
          return n;
        delete names[n.str];
        return c;
      }
      function canOptimize(e) {
        return e instanceof code_1._Code && e._items.some((c) => c instanceof code_1.Name && names[c.str] === 1 && constants[c.str] !== void 0);
      }
    }
    function subtractNames(names, from) {
      for (const n in from)
        names[n] = (names[n] || 0) - (from[n] || 0);
    }
    function not(x) {
      return typeof x == "boolean" || typeof x == "number" || x === null ? !x : (0, code_1._)`!${par(x)}`;
    }
    exports.not = not;
    var andCode = mappend(exports.operators.AND);
    function and(...args) {
      return args.reduce(andCode);
    }
    exports.and = and;
    var orCode = mappend(exports.operators.OR);
    function or(...args) {
      return args.reduce(orCode);
    }
    exports.or = or;
    function mappend(op) {
      return (x, y) => x === code_1.nil ? y : y === code_1.nil ? x : (0, code_1._)`${par(x)} ${op} ${par(y)}`;
    }
    function par(x) {
      return x instanceof code_1.Name ? x : (0, code_1._)`(${x})`;
    }
  }
});

// ../node_modules/ajv/dist/compile/util.js
var require_util = __commonJS({
  "../node_modules/ajv/dist/compile/util.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.checkStrictMode = exports.getErrorPath = exports.Type = exports.useFunc = exports.setEvaluated = exports.evaluatedPropsToName = exports.mergeEvaluated = exports.eachItem = exports.unescapeJsonPointer = exports.escapeJsonPointer = exports.escapeFragment = exports.unescapeFragment = exports.schemaRefOrVal = exports.schemaHasRulesButRef = exports.schemaHasRules = exports.checkUnknownRules = exports.alwaysValidSchema = exports.toHash = void 0;
    var codegen_1 = require_codegen();
    var code_1 = require_code();
    function toHash(arr) {
      const hash = {};
      for (const item of arr)
        hash[item] = true;
      return hash;
    }
    exports.toHash = toHash;
    function alwaysValidSchema(it, schema) {
      if (typeof schema == "boolean")
        return schema;
      if (Object.keys(schema).length === 0)
        return true;
      checkUnknownRules(it, schema);
      return !schemaHasRules(schema, it.self.RULES.all);
    }
    exports.alwaysValidSchema = alwaysValidSchema;
    function checkUnknownRules(it, schema = it.schema) {
      const { opts, self } = it;
      if (!opts.strictSchema)
        return;
      if (typeof schema === "boolean")
        return;
      const rules = self.RULES.keywords;
      for (const key in schema) {
        if (!rules[key])
          checkStrictMode(it, `unknown keyword: "${key}"`);
      }
    }
    exports.checkUnknownRules = checkUnknownRules;
    function schemaHasRules(schema, rules) {
      if (typeof schema == "boolean")
        return !schema;
      for (const key in schema)
        if (rules[key])
          return true;
      return false;
    }
    exports.schemaHasRules = schemaHasRules;
    function schemaHasRulesButRef(schema, RULES) {
      if (typeof schema == "boolean")
        return !schema;
      for (const key in schema)
        if (key !== "$ref" && RULES.all[key])
          return true;
      return false;
    }
    exports.schemaHasRulesButRef = schemaHasRulesButRef;
    function schemaRefOrVal({ topSchemaRef, schemaPath }, schema, keyword, $data) {
      if (!$data) {
        if (typeof schema == "number" || typeof schema == "boolean")
          return schema;
        if (typeof schema == "string")
          return (0, codegen_1._)`${schema}`;
      }
      return (0, codegen_1._)`${topSchemaRef}${schemaPath}${(0, codegen_1.getProperty)(keyword)}`;
    }
    exports.schemaRefOrVal = schemaRefOrVal;
    function unescapeFragment(str) {
      return unescapeJsonPointer(decodeURIComponent(str));
    }
    exports.unescapeFragment = unescapeFragment;
    function escapeFragment(str) {
      return encodeURIComponent(escapeJsonPointer(str));
    }
    exports.escapeFragment = escapeFragment;
    function escapeJsonPointer(str) {
      if (typeof str == "number")
        return `${str}`;
      return str.replace(/~/g, "~0").replace(/\//g, "~1");
    }
    exports.escapeJsonPointer = escapeJsonPointer;
    function unescapeJsonPointer(str) {
      return str.replace(/~1/g, "/").replace(/~0/g, "~");
    }
    exports.unescapeJsonPointer = unescapeJsonPointer;
    function eachItem(xs, f) {
      if (Array.isArray(xs)) {
        for (const x of xs)
          f(x);
      } else {
        f(xs);
      }
    }
    exports.eachItem = eachItem;
    function makeMergeEvaluated({ mergeNames, mergeToName, mergeValues, resultToName }) {
      return (gen, from, to, toName) => {
        const res = to === void 0 ? from : to instanceof codegen_1.Name ? (from instanceof codegen_1.Name ? mergeNames(gen, from, to) : mergeToName(gen, from, to), to) : from instanceof codegen_1.Name ? (mergeToName(gen, to, from), from) : mergeValues(from, to);
        return toName === codegen_1.Name && !(res instanceof codegen_1.Name) ? resultToName(gen, res) : res;
      };
    }
    exports.mergeEvaluated = {
      props: makeMergeEvaluated({
        mergeNames: (gen, from, to) => gen.if((0, codegen_1._)`${to} !== true && ${from} !== undefined`, () => {
          gen.if((0, codegen_1._)`${from} === true`, () => gen.assign(to, true), () => gen.assign(to, (0, codegen_1._)`${to} || {}`).code((0, codegen_1._)`Object.assign(${to}, ${from})`));
        }),
        mergeToName: (gen, from, to) => gen.if((0, codegen_1._)`${to} !== true`, () => {
          if (from === true) {
            gen.assign(to, true);
          } else {
            gen.assign(to, (0, codegen_1._)`${to} || {}`);
            setEvaluated(gen, to, from);
          }
        }),
        mergeValues: (from, to) => from === true ? true : { ...from, ...to },
        resultToName: evaluatedPropsToName
      }),
      items: makeMergeEvaluated({
        mergeNames: (gen, from, to) => gen.if((0, codegen_1._)`${to} !== true && ${from} !== undefined`, () => gen.assign(to, (0, codegen_1._)`${from} === true ? true : ${to} > ${from} ? ${to} : ${from}`)),
        mergeToName: (gen, from, to) => gen.if((0, codegen_1._)`${to} !== true`, () => gen.assign(to, from === true ? true : (0, codegen_1._)`${to} > ${from} ? ${to} : ${from}`)),
        mergeValues: (from, to) => from === true ? true : Math.max(from, to),
        resultToName: (gen, items) => gen.var("items", items)
      })
    };
    function evaluatedPropsToName(gen, ps) {
      if (ps === true)
        return gen.var("props", true);
      const props = gen.var("props", (0, codegen_1._)`{}`);
      if (ps !== void 0)
        setEvaluated(gen, props, ps);
      return props;
    }
    exports.evaluatedPropsToName = evaluatedPropsToName;
    function setEvaluated(gen, props, ps) {
      Object.keys(ps).forEach((p) => gen.assign((0, codegen_1._)`${props}${(0, codegen_1.getProperty)(p)}`, true));
    }
    exports.setEvaluated = setEvaluated;
    var snippets = {};
    function useFunc(gen, f) {
      return gen.scopeValue("func", {
        ref: f,
        code: snippets[f.code] || (snippets[f.code] = new code_1._Code(f.code))
      });
    }
    exports.useFunc = useFunc;
    var Type;
    (function(Type2) {
      Type2[Type2["Num"] = 0] = "Num";
      Type2[Type2["Str"] = 1] = "Str";
    })(Type || (exports.Type = Type = {}));
    function getErrorPath(dataProp, dataPropType, jsPropertySyntax) {
      if (dataProp instanceof codegen_1.Name) {
        const isNumber = dataPropType === Type.Num;
        return jsPropertySyntax ? isNumber ? (0, codegen_1._)`"[" + ${dataProp} + "]"` : (0, codegen_1._)`"['" + ${dataProp} + "']"` : isNumber ? (0, codegen_1._)`"/" + ${dataProp}` : (0, codegen_1._)`"/" + ${dataProp}.replace(/~/g, "~0").replace(/\\//g, "~1")`;
      }
      return jsPropertySyntax ? (0, codegen_1.getProperty)(dataProp).toString() : "/" + escapeJsonPointer(dataProp);
    }
    exports.getErrorPath = getErrorPath;
    function checkStrictMode(it, msg, mode = it.opts.strictSchema) {
      if (!mode)
        return;
      msg = `strict mode: ${msg}`;
      if (mode === true)
        throw new Error(msg);
      it.self.logger.warn(msg);
    }
    exports.checkStrictMode = checkStrictMode;
  }
});

// ../node_modules/ajv/dist/compile/names.js
var require_names = __commonJS({
  "../node_modules/ajv/dist/compile/names.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var codegen_1 = require_codegen();
    var names = {
      // validation function arguments
      data: new codegen_1.Name("data"),
      // data passed to validation function
      // args passed from referencing schema
      valCxt: new codegen_1.Name("valCxt"),
      // validation/data context - should not be used directly, it is destructured to the names below
      instancePath: new codegen_1.Name("instancePath"),
      parentData: new codegen_1.Name("parentData"),
      parentDataProperty: new codegen_1.Name("parentDataProperty"),
      rootData: new codegen_1.Name("rootData"),
      // root data - same as the data passed to the first/top validation function
      dynamicAnchors: new codegen_1.Name("dynamicAnchors"),
      // used to support recursiveRef and dynamicRef
      // function scoped variables
      vErrors: new codegen_1.Name("vErrors"),
      // null or array of validation errors
      errors: new codegen_1.Name("errors"),
      // counter of validation errors
      this: new codegen_1.Name("this"),
      // "globals"
      self: new codegen_1.Name("self"),
      scope: new codegen_1.Name("scope"),
      // JTD serialize/parse name for JSON string and position
      json: new codegen_1.Name("json"),
      jsonPos: new codegen_1.Name("jsonPos"),
      jsonLen: new codegen_1.Name("jsonLen"),
      jsonPart: new codegen_1.Name("jsonPart")
    };
    exports.default = names;
  }
});

// ../node_modules/ajv/dist/compile/errors.js
var require_errors = __commonJS({
  "../node_modules/ajv/dist/compile/errors.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.extendErrors = exports.resetErrorsCount = exports.reportExtraError = exports.reportError = exports.keyword$DataError = exports.keywordError = void 0;
    var codegen_1 = require_codegen();
    var util_1 = require_util();
    var names_1 = require_names();
    exports.keywordError = {
      message: ({ keyword }) => (0, codegen_1.str)`must pass "${keyword}" keyword validation`
    };
    exports.keyword$DataError = {
      message: ({ keyword, schemaType }) => schemaType ? (0, codegen_1.str)`"${keyword}" keyword must be ${schemaType} ($data)` : (0, codegen_1.str)`"${keyword}" keyword is invalid ($data)`
    };
    function reportError(cxt, error = exports.keywordError, errorPaths, overrideAllErrors) {
      const { it } = cxt;
      const { gen, compositeRule, allErrors } = it;
      const errObj = errorObjectCode(cxt, error, errorPaths);
      if (overrideAllErrors !== null && overrideAllErrors !== void 0 ? overrideAllErrors : compositeRule || allErrors) {
        addError(gen, errObj);
      } else {
        returnErrors(it, (0, codegen_1._)`[${errObj}]`);
      }
    }
    exports.reportError = reportError;
    function reportExtraError(cxt, error = exports.keywordError, errorPaths) {
      const { it } = cxt;
      const { gen, compositeRule, allErrors } = it;
      const errObj = errorObjectCode(cxt, error, errorPaths);
      addError(gen, errObj);
      if (!(compositeRule || allErrors)) {
        returnErrors(it, names_1.default.vErrors);
      }
    }
    exports.reportExtraError = reportExtraError;
    function resetErrorsCount(gen, errsCount) {
      gen.assign(names_1.default.errors, errsCount);
      gen.if((0, codegen_1._)`${names_1.default.vErrors} !== null`, () => gen.if(errsCount, () => gen.assign((0, codegen_1._)`${names_1.default.vErrors}.length`, errsCount), () => gen.assign(names_1.default.vErrors, null)));
    }
    exports.resetErrorsCount = resetErrorsCount;
    function extendErrors({ gen, keyword, schemaValue, data, errsCount, it }) {
      if (errsCount === void 0)
        throw new Error("ajv implementation error");
      const err = gen.name("err");
      gen.forRange("i", errsCount, names_1.default.errors, (i) => {
        gen.const(err, (0, codegen_1._)`${names_1.default.vErrors}[${i}]`);
        gen.if((0, codegen_1._)`${err}.instancePath === undefined`, () => gen.assign((0, codegen_1._)`${err}.instancePath`, (0, codegen_1.strConcat)(names_1.default.instancePath, it.errorPath)));
        gen.assign((0, codegen_1._)`${err}.schemaPath`, (0, codegen_1.str)`${it.errSchemaPath}/${keyword}`);
        if (it.opts.verbose) {
          gen.assign((0, codegen_1._)`${err}.schema`, schemaValue);
          gen.assign((0, codegen_1._)`${err}.data`, data);
        }
      });
    }
    exports.extendErrors = extendErrors;
    function addError(gen, errObj) {
      const err = gen.const("err", errObj);
      gen.if((0, codegen_1._)`${names_1.default.vErrors} === null`, () => gen.assign(names_1.default.vErrors, (0, codegen_1._)`[${err}]`), (0, codegen_1._)`${names_1.default.vErrors}.push(${err})`);
      gen.code((0, codegen_1._)`${names_1.default.errors}++`);
    }
    function returnErrors(it, errs) {
      const { gen, validateName, schemaEnv } = it;
      if (schemaEnv.$async) {
        gen.throw((0, codegen_1._)`new ${it.ValidationError}(${errs})`);
      } else {
        gen.assign((0, codegen_1._)`${validateName}.errors`, errs);
        gen.return(false);
      }
    }
    var E = {
      keyword: new codegen_1.Name("keyword"),
      schemaPath: new codegen_1.Name("schemaPath"),
      // also used in JTD errors
      params: new codegen_1.Name("params"),
      propertyName: new codegen_1.Name("propertyName"),
      message: new codegen_1.Name("message"),
      schema: new codegen_1.Name("schema"),
      parentSchema: new codegen_1.Name("parentSchema")
    };
    function errorObjectCode(cxt, error, errorPaths) {
      const { createErrors } = cxt.it;
      if (createErrors === false)
        return (0, codegen_1._)`{}`;
      return errorObject(cxt, error, errorPaths);
    }
    function errorObject(cxt, error, errorPaths = {}) {
      const { gen, it } = cxt;
      const keyValues = [
        errorInstancePath(it, errorPaths),
        errorSchemaPath(cxt, errorPaths)
      ];
      extraErrorProps(cxt, error, keyValues);
      return gen.object(...keyValues);
    }
    function errorInstancePath({ errorPath }, { instancePath }) {
      const instPath = instancePath ? (0, codegen_1.str)`${errorPath}${(0, util_1.getErrorPath)(instancePath, util_1.Type.Str)}` : errorPath;
      return [names_1.default.instancePath, (0, codegen_1.strConcat)(names_1.default.instancePath, instPath)];
    }
    function errorSchemaPath({ keyword, it: { errSchemaPath } }, { schemaPath, parentSchema }) {
      let schPath = parentSchema ? errSchemaPath : (0, codegen_1.str)`${errSchemaPath}/${keyword}`;
      if (schemaPath) {
        schPath = (0, codegen_1.str)`${schPath}${(0, util_1.getErrorPath)(schemaPath, util_1.Type.Str)}`;
      }
      return [E.schemaPath, schPath];
    }
    function extraErrorProps(cxt, { params, message }, keyValues) {
      const { keyword, data, schemaValue, it } = cxt;
      const { opts, propertyName, topSchemaRef, schemaPath } = it;
      keyValues.push([E.keyword, keyword], [E.params, typeof params == "function" ? params(cxt) : params || (0, codegen_1._)`{}`]);
      if (opts.messages) {
        keyValues.push([E.message, typeof message == "function" ? message(cxt) : message]);
      }
      if (opts.verbose) {
        keyValues.push([E.schema, schemaValue], [E.parentSchema, (0, codegen_1._)`${topSchemaRef}${schemaPath}`], [names_1.default.data, data]);
      }
      if (propertyName)
        keyValues.push([E.propertyName, propertyName]);
    }
  }
});

// ../node_modules/ajv/dist/compile/validate/boolSchema.js
var require_boolSchema = __commonJS({
  "../node_modules/ajv/dist/compile/validate/boolSchema.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.boolOrEmptySchema = exports.topBoolOrEmptySchema = void 0;
    var errors_1 = require_errors();
    var codegen_1 = require_codegen();
    var names_1 = require_names();
    var boolError = {
      message: "boolean schema is false"
    };
    function topBoolOrEmptySchema(it) {
      const { gen, schema, validateName } = it;
      if (schema === false) {
        falseSchemaError(it, false);
      } else if (typeof schema == "object" && schema.$async === true) {
        gen.return(names_1.default.data);
      } else {
        gen.assign((0, codegen_1._)`${validateName}.errors`, null);
        gen.return(true);
      }
    }
    exports.topBoolOrEmptySchema = topBoolOrEmptySchema;
    function boolOrEmptySchema(it, valid) {
      const { gen, schema } = it;
      if (schema === false) {
        gen.var(valid, false);
        falseSchemaError(it);
      } else {
        gen.var(valid, true);
      }
    }
    exports.boolOrEmptySchema = boolOrEmptySchema;
    function falseSchemaError(it, overrideAllErrors) {
      const { gen, data } = it;
      const cxt = {
        gen,
        keyword: "false schema",
        data,
        schema: false,
        schemaCode: false,
        schemaValue: false,
        params: {},
        it
      };
      (0, errors_1.reportError)(cxt, boolError, void 0, overrideAllErrors);
    }
  }
});

// ../node_modules/ajv/dist/compile/rules.js
var require_rules = __commonJS({
  "../node_modules/ajv/dist/compile/rules.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.getRules = exports.isJSONType = void 0;
    var _jsonTypes = ["string", "number", "integer", "boolean", "null", "object", "array"];
    var jsonTypes = new Set(_jsonTypes);
    function isJSONType(x) {
      return typeof x == "string" && jsonTypes.has(x);
    }
    exports.isJSONType = isJSONType;
    function getRules() {
      const groups = {
        number: { type: "number", rules: [] },
        string: { type: "string", rules: [] },
        array: { type: "array", rules: [] },
        object: { type: "object", rules: [] }
      };
      return {
        types: { ...groups, integer: true, boolean: true, null: true },
        rules: [{ rules: [] }, groups.number, groups.string, groups.array, groups.object],
        post: { rules: [] },
        all: {},
        keywords: {}
      };
    }
    exports.getRules = getRules;
  }
});

// ../node_modules/ajv/dist/compile/validate/applicability.js
var require_applicability = __commonJS({
  "../node_modules/ajv/dist/compile/validate/applicability.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.shouldUseRule = exports.shouldUseGroup = exports.schemaHasRulesForType = void 0;
    function schemaHasRulesForType({ schema, self }, type) {
      const group = self.RULES.types[type];
      return group && group !== true && shouldUseGroup(schema, group);
    }
    exports.schemaHasRulesForType = schemaHasRulesForType;
    function shouldUseGroup(schema, group) {
      return group.rules.some((rule) => shouldUseRule(schema, rule));
    }
    exports.shouldUseGroup = shouldUseGroup;
    function shouldUseRule(schema, rule) {
      var _a;
      return schema[rule.keyword] !== void 0 || ((_a = rule.definition.implements) === null || _a === void 0 ? void 0 : _a.some((kwd) => schema[kwd] !== void 0));
    }
    exports.shouldUseRule = shouldUseRule;
  }
});

// ../node_modules/ajv/dist/compile/validate/dataType.js
var require_dataType = __commonJS({
  "../node_modules/ajv/dist/compile/validate/dataType.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.reportTypeError = exports.checkDataTypes = exports.checkDataType = exports.coerceAndCheckDataType = exports.getJSONTypes = exports.getSchemaTypes = exports.DataType = void 0;
    var rules_1 = require_rules();
    var applicability_1 = require_applicability();
    var errors_1 = require_errors();
    var codegen_1 = require_codegen();
    var util_1 = require_util();
    var DataType;
    (function(DataType2) {
      DataType2[DataType2["Correct"] = 0] = "Correct";
      DataType2[DataType2["Wrong"] = 1] = "Wrong";
    })(DataType || (exports.DataType = DataType = {}));
    function getSchemaTypes(schema) {
      const types = getJSONTypes(schema.type);
      const hasNull = types.includes("null");
      if (hasNull) {
        if (schema.nullable === false)
          throw new Error("type: null contradicts nullable: false");
      } else {
        if (!types.length && schema.nullable !== void 0) {
          throw new Error('"nullable" cannot be used without "type"');
        }
        if (schema.nullable === true)
          types.push("null");
      }
      return types;
    }
    exports.getSchemaTypes = getSchemaTypes;
    function getJSONTypes(ts) {
      const types = Array.isArray(ts) ? ts : ts ? [ts] : [];
      if (types.every(rules_1.isJSONType))
        return types;
      throw new Error("type must be JSONType or JSONType[]: " + types.join(","));
    }
    exports.getJSONTypes = getJSONTypes;
    function coerceAndCheckDataType(it, types) {
      const { gen, data, opts } = it;
      const coerceTo = coerceToTypes(types, opts.coerceTypes);
      const checkTypes = types.length > 0 && !(coerceTo.length === 0 && types.length === 1 && (0, applicability_1.schemaHasRulesForType)(it, types[0]));
      if (checkTypes) {
        const wrongType = checkDataTypes(types, data, opts.strictNumbers, DataType.Wrong);
        gen.if(wrongType, () => {
          if (coerceTo.length)
            coerceData(it, types, coerceTo);
          else
            reportTypeError(it);
        });
      }
      return checkTypes;
    }
    exports.coerceAndCheckDataType = coerceAndCheckDataType;
    var COERCIBLE = /* @__PURE__ */ new Set(["string", "number", "integer", "boolean", "null"]);
    function coerceToTypes(types, coerceTypes) {
      return coerceTypes ? types.filter((t) => COERCIBLE.has(t) || coerceTypes === "array" && t === "array") : [];
    }
    function coerceData(it, types, coerceTo) {
      const { gen, data, opts } = it;
      const dataType = gen.let("dataType", (0, codegen_1._)`typeof ${data}`);
      const coerced = gen.let("coerced", (0, codegen_1._)`undefined`);
      if (opts.coerceTypes === "array") {
        gen.if((0, codegen_1._)`${dataType} == 'object' && Array.isArray(${data}) && ${data}.length == 1`, () => gen.assign(data, (0, codegen_1._)`${data}[0]`).assign(dataType, (0, codegen_1._)`typeof ${data}`).if(checkDataTypes(types, data, opts.strictNumbers), () => gen.assign(coerced, data)));
      }
      gen.if((0, codegen_1._)`${coerced} !== undefined`);
      for (const t of coerceTo) {
        if (COERCIBLE.has(t) || t === "array" && opts.coerceTypes === "array") {
          coerceSpecificType(t);
        }
      }
      gen.else();
      reportTypeError(it);
      gen.endIf();
      gen.if((0, codegen_1._)`${coerced} !== undefined`, () => {
        gen.assign(data, coerced);
        assignParentData(it, coerced);
      });
      function coerceSpecificType(t) {
        switch (t) {
          case "string":
            gen.elseIf((0, codegen_1._)`${dataType} == "number" || ${dataType} == "boolean"`).assign(coerced, (0, codegen_1._)`"" + ${data}`).elseIf((0, codegen_1._)`${data} === null`).assign(coerced, (0, codegen_1._)`""`);
            return;
          case "number":
            gen.elseIf((0, codegen_1._)`${dataType} == "boolean" || ${data} === null
              || (${dataType} == "string" && ${data} && ${data} == +${data})`).assign(coerced, (0, codegen_1._)`+${data}`);
            return;
          case "integer":
            gen.elseIf((0, codegen_1._)`${dataType} === "boolean" || ${data} === null
              || (${dataType} === "string" && ${data} && ${data} == +${data} && !(${data} % 1))`).assign(coerced, (0, codegen_1._)`+${data}`);
            return;
          case "boolean":
            gen.elseIf((0, codegen_1._)`${data} === "false" || ${data} === 0 || ${data} === null`).assign(coerced, false).elseIf((0, codegen_1._)`${data} === "true" || ${data} === 1`).assign(coerced, true);
            return;
          case "null":
            gen.elseIf((0, codegen_1._)`${data} === "" || ${data} === 0 || ${data} === false`);
            gen.assign(coerced, null);
            return;
          case "array":
            gen.elseIf((0, codegen_1._)`${dataType} === "string" || ${dataType} === "number"
              || ${dataType} === "boolean" || ${data} === null`).assign(coerced, (0, codegen_1._)`[${data}]`);
        }
      }
    }
    function assignParentData({ gen, parentData, parentDataProperty }, expr) {
      gen.if((0, codegen_1._)`${parentData} !== undefined`, () => gen.assign((0, codegen_1._)`${parentData}[${parentDataProperty}]`, expr));
    }
    function checkDataType(dataType, data, strictNums, correct = DataType.Correct) {
      const EQ = correct === DataType.Correct ? codegen_1.operators.EQ : codegen_1.operators.NEQ;
      let cond;
      switch (dataType) {
        case "null":
          return (0, codegen_1._)`${data} ${EQ} null`;
        case "array":
          cond = (0, codegen_1._)`Array.isArray(${data})`;
          break;
        case "object":
          cond = (0, codegen_1._)`${data} && typeof ${data} == "object" && !Array.isArray(${data})`;
          break;
        case "integer":
          cond = numCond((0, codegen_1._)`!(${data} % 1) && !isNaN(${data})`);
          break;
        case "number":
          cond = numCond();
          break;
        default:
          return (0, codegen_1._)`typeof ${data} ${EQ} ${dataType}`;
      }
      return correct === DataType.Correct ? cond : (0, codegen_1.not)(cond);
      function numCond(_cond = codegen_1.nil) {
        return (0, codegen_1.and)((0, codegen_1._)`typeof ${data} == "number"`, _cond, strictNums ? (0, codegen_1._)`isFinite(${data})` : codegen_1.nil);
      }
    }
    exports.checkDataType = checkDataType;
    function checkDataTypes(dataTypes, data, strictNums, correct) {
      if (dataTypes.length === 1) {
        return checkDataType(dataTypes[0], data, strictNums, correct);
      }
      let cond;
      const types = (0, util_1.toHash)(dataTypes);
      if (types.array && types.object) {
        const notObj = (0, codegen_1._)`typeof ${data} != "object"`;
        cond = types.null ? notObj : (0, codegen_1._)`!${data} || ${notObj}`;
        delete types.null;
        delete types.array;
        delete types.object;
      } else {
        cond = codegen_1.nil;
      }
      if (types.number)
        delete types.integer;
      for (const t in types)
        cond = (0, codegen_1.and)(cond, checkDataType(t, data, strictNums, correct));
      return cond;
    }
    exports.checkDataTypes = checkDataTypes;
    var typeError = {
      message: ({ schema }) => `must be ${schema}`,
      params: ({ schema, schemaValue }) => typeof schema == "string" ? (0, codegen_1._)`{type: ${schema}}` : (0, codegen_1._)`{type: ${schemaValue}}`
    };
    function reportTypeError(it) {
      const cxt = getTypeErrorContext(it);
      (0, errors_1.reportError)(cxt, typeError);
    }
    exports.reportTypeError = reportTypeError;
    function getTypeErrorContext(it) {
      const { gen, data, schema } = it;
      const schemaCode = (0, util_1.schemaRefOrVal)(it, schema, "type");
      return {
        gen,
        keyword: "type",
        data,
        schema: schema.type,
        schemaCode,
        schemaValue: schemaCode,
        parentSchema: schema,
        params: {},
        it
      };
    }
  }
});

// ../node_modules/ajv/dist/compile/validate/defaults.js
var require_defaults = __commonJS({
  "../node_modules/ajv/dist/compile/validate/defaults.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.assignDefaults = void 0;
    var codegen_1 = require_codegen();
    var util_1 = require_util();
    function assignDefaults(it, ty) {
      const { properties, items } = it.schema;
      if (ty === "object" && properties) {
        for (const key in properties) {
          assignDefault(it, key, properties[key].default);
        }
      } else if (ty === "array" && Array.isArray(items)) {
        items.forEach((sch, i) => assignDefault(it, i, sch.default));
      }
    }
    exports.assignDefaults = assignDefaults;
    function assignDefault(it, prop, defaultValue) {
      const { gen, compositeRule, data, opts } = it;
      if (defaultValue === void 0)
        return;
      const childData = (0, codegen_1._)`${data}${(0, codegen_1.getProperty)(prop)}`;
      if (compositeRule) {
        (0, util_1.checkStrictMode)(it, `default is ignored for: ${childData}`);
        return;
      }
      let condition = (0, codegen_1._)`${childData} === undefined`;
      if (opts.useDefaults === "empty") {
        condition = (0, codegen_1._)`${condition} || ${childData} === null || ${childData} === ""`;
      }
      gen.if(condition, (0, codegen_1._)`${childData} = ${(0, codegen_1.stringify)(defaultValue)}`);
    }
  }
});

// ../node_modules/ajv/dist/vocabularies/code.js
var require_code2 = __commonJS({
  "../node_modules/ajv/dist/vocabularies/code.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.validateUnion = exports.validateArray = exports.usePattern = exports.callValidateCode = exports.schemaProperties = exports.allSchemaProperties = exports.noPropertyInData = exports.propertyInData = exports.isOwnProperty = exports.hasPropFunc = exports.reportMissingProp = exports.checkMissingProp = exports.checkReportMissingProp = void 0;
    var codegen_1 = require_codegen();
    var util_1 = require_util();
    var names_1 = require_names();
    var util_2 = require_util();
    function checkReportMissingProp(cxt, prop) {
      const { gen, data, it } = cxt;
      gen.if(noPropertyInData(gen, data, prop, it.opts.ownProperties), () => {
        cxt.setParams({ missingProperty: (0, codegen_1._)`${prop}` }, true);
        cxt.error();
      });
    }
    exports.checkReportMissingProp = checkReportMissingProp;
    function checkMissingProp({ gen, data, it: { opts } }, properties, missing) {
      return (0, codegen_1.or)(...properties.map((prop) => (0, codegen_1.and)(noPropertyInData(gen, data, prop, opts.ownProperties), (0, codegen_1._)`${missing} = ${prop}`)));
    }
    exports.checkMissingProp = checkMissingProp;
    function reportMissingProp(cxt, missing) {
      cxt.setParams({ missingProperty: missing }, true);
      cxt.error();
    }
    exports.reportMissingProp = reportMissingProp;
    function hasPropFunc(gen) {
      return gen.scopeValue("func", {
        // eslint-disable-next-line @typescript-eslint/unbound-method
        ref: Object.prototype.hasOwnProperty,
        code: (0, codegen_1._)`Object.prototype.hasOwnProperty`
      });
    }
    exports.hasPropFunc = hasPropFunc;
    function isOwnProperty(gen, data, property) {
      return (0, codegen_1._)`${hasPropFunc(gen)}.call(${data}, ${property})`;
    }
    exports.isOwnProperty = isOwnProperty;
    function propertyInData(gen, data, property, ownProperties) {
      const cond = (0, codegen_1._)`${data}${(0, codegen_1.getProperty)(property)} !== undefined`;
      return ownProperties ? (0, codegen_1._)`${cond} && ${isOwnProperty(gen, data, property)}` : cond;
    }
    exports.propertyInData = propertyInData;
    function noPropertyInData(gen, data, property, ownProperties) {
      const cond = (0, codegen_1._)`${data}${(0, codegen_1.getProperty)(property)} === undefined`;
      return ownProperties ? (0, codegen_1.or)(cond, (0, codegen_1.not)(isOwnProperty(gen, data, property))) : cond;
    }
    exports.noPropertyInData = noPropertyInData;
    function allSchemaProperties(schemaMap) {
      return schemaMap ? Object.keys(schemaMap).filter((p) => p !== "__proto__") : [];
    }
    exports.allSchemaProperties = allSchemaProperties;
    function schemaProperties(it, schemaMap) {
      return allSchemaProperties(schemaMap).filter((p) => !(0, util_1.alwaysValidSchema)(it, schemaMap[p]));
    }
    exports.schemaProperties = schemaProperties;
    function callValidateCode({ schemaCode, data, it: { gen, topSchemaRef, schemaPath, errorPath }, it }, func, context, passSchema) {
      const dataAndSchema = passSchema ? (0, codegen_1._)`${schemaCode}, ${data}, ${topSchemaRef}${schemaPath}` : data;
      const valCxt = [
        [names_1.default.instancePath, (0, codegen_1.strConcat)(names_1.default.instancePath, errorPath)],
        [names_1.default.parentData, it.parentData],
        [names_1.default.parentDataProperty, it.parentDataProperty],
        [names_1.default.rootData, names_1.default.rootData]
      ];
      if (it.opts.dynamicRef)
        valCxt.push([names_1.default.dynamicAnchors, names_1.default.dynamicAnchors]);
      const args = (0, codegen_1._)`${dataAndSchema}, ${gen.object(...valCxt)}`;
      return context !== codegen_1.nil ? (0, codegen_1._)`${func}.call(${context}, ${args})` : (0, codegen_1._)`${func}(${args})`;
    }
    exports.callValidateCode = callValidateCode;
    var newRegExp = (0, codegen_1._)`new RegExp`;
    function usePattern({ gen, it: { opts } }, pattern) {
      const u = opts.unicodeRegExp ? "u" : "";
      const { regExp } = opts.code;
      const rx = regExp(pattern, u);
      return gen.scopeValue("pattern", {
        key: rx.toString(),
        ref: rx,
        code: (0, codegen_1._)`${regExp.code === "new RegExp" ? newRegExp : (0, util_2.useFunc)(gen, regExp)}(${pattern}, ${u})`
      });
    }
    exports.usePattern = usePattern;
    function validateArray(cxt) {
      const { gen, data, keyword, it } = cxt;
      const valid = gen.name("valid");
      if (it.allErrors) {
        const validArr = gen.let("valid", true);
        validateItems(() => gen.assign(validArr, false));
        return validArr;
      }
      gen.var(valid, true);
      validateItems(() => gen.break());
      return valid;
      function validateItems(notValid) {
        const len = gen.const("len", (0, codegen_1._)`${data}.length`);
        gen.forRange("i", 0, len, (i) => {
          cxt.subschema({
            keyword,
            dataProp: i,
            dataPropType: util_1.Type.Num
          }, valid);
          gen.if((0, codegen_1.not)(valid), notValid);
        });
      }
    }
    exports.validateArray = validateArray;
    function validateUnion(cxt) {
      const { gen, schema, keyword, it } = cxt;
      if (!Array.isArray(schema))
        throw new Error("ajv implementation error");
      const alwaysValid = schema.some((sch) => (0, util_1.alwaysValidSchema)(it, sch));
      if (alwaysValid && !it.opts.unevaluated)
        return;
      const valid = gen.let("valid", false);
      const schValid = gen.name("_valid");
      gen.block(() => schema.forEach((_sch, i) => {
        const schCxt = cxt.subschema({
          keyword,
          schemaProp: i,
          compositeRule: true
        }, schValid);
        gen.assign(valid, (0, codegen_1._)`${valid} || ${schValid}`);
        const merged = cxt.mergeValidEvaluated(schCxt, schValid);
        if (!merged)
          gen.if((0, codegen_1.not)(valid));
      }));
      cxt.result(valid, () => cxt.reset(), () => cxt.error(true));
    }
    exports.validateUnion = validateUnion;
  }
});

// ../node_modules/ajv/dist/compile/validate/keyword.js
var require_keyword = __commonJS({
  "../node_modules/ajv/dist/compile/validate/keyword.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.validateKeywordUsage = exports.validSchemaType = exports.funcKeywordCode = exports.macroKeywordCode = void 0;
    var codegen_1 = require_codegen();
    var names_1 = require_names();
    var code_1 = require_code2();
    var errors_1 = require_errors();
    function macroKeywordCode(cxt, def) {
      const { gen, keyword, schema, parentSchema, it } = cxt;
      const macroSchema = def.macro.call(it.self, schema, parentSchema, it);
      const schemaRef = useKeyword(gen, keyword, macroSchema);
      if (it.opts.validateSchema !== false)
        it.self.validateSchema(macroSchema, true);
      const valid = gen.name("valid");
      cxt.subschema({
        schema: macroSchema,
        schemaPath: codegen_1.nil,
        errSchemaPath: `${it.errSchemaPath}/${keyword}`,
        topSchemaRef: schemaRef,
        compositeRule: true
      }, valid);
      cxt.pass(valid, () => cxt.error(true));
    }
    exports.macroKeywordCode = macroKeywordCode;
    function funcKeywordCode(cxt, def) {
      var _a;
      const { gen, keyword, schema, parentSchema, $data, it } = cxt;
      checkAsyncKeyword(it, def);
      const validate2 = !$data && def.compile ? def.compile.call(it.self, schema, parentSchema, it) : def.validate;
      const validateRef = useKeyword(gen, keyword, validate2);
      const valid = gen.let("valid");
      cxt.block$data(valid, validateKeyword);
      cxt.ok((_a = def.valid) !== null && _a !== void 0 ? _a : valid);
      function validateKeyword() {
        if (def.errors === false) {
          assignValid();
          if (def.modifying)
            modifyData(cxt);
          reportErrs(() => cxt.error());
        } else {
          const ruleErrs = def.async ? validateAsync() : validateSync();
          if (def.modifying)
            modifyData(cxt);
          reportErrs(() => addErrs(cxt, ruleErrs));
        }
      }
      function validateAsync() {
        const ruleErrs = gen.let("ruleErrs", null);
        gen.try(() => assignValid((0, codegen_1._)`await `), (e) => gen.assign(valid, false).if((0, codegen_1._)`${e} instanceof ${it.ValidationError}`, () => gen.assign(ruleErrs, (0, codegen_1._)`${e}.errors`), () => gen.throw(e)));
        return ruleErrs;
      }
      function validateSync() {
        const validateErrs = (0, codegen_1._)`${validateRef}.errors`;
        gen.assign(validateErrs, null);
        assignValid(codegen_1.nil);
        return validateErrs;
      }
      function assignValid(_await = def.async ? (0, codegen_1._)`await ` : codegen_1.nil) {
        const passCxt = it.opts.passContext ? names_1.default.this : names_1.default.self;
        const passSchema = !("compile" in def && !$data || def.schema === false);
        gen.assign(valid, (0, codegen_1._)`${_await}${(0, code_1.callValidateCode)(cxt, validateRef, passCxt, passSchema)}`, def.modifying);
      }
      function reportErrs(errors) {
        var _a2;
        gen.if((0, codegen_1.not)((_a2 = def.valid) !== null && _a2 !== void 0 ? _a2 : valid), errors);
      }
    }
    exports.funcKeywordCode = funcKeywordCode;
    function modifyData(cxt) {
      const { gen, data, it } = cxt;
      gen.if(it.parentData, () => gen.assign(data, (0, codegen_1._)`${it.parentData}[${it.parentDataProperty}]`));
    }
    function addErrs(cxt, errs) {
      const { gen } = cxt;
      gen.if((0, codegen_1._)`Array.isArray(${errs})`, () => {
        gen.assign(names_1.default.vErrors, (0, codegen_1._)`${names_1.default.vErrors} === null ? ${errs} : ${names_1.default.vErrors}.concat(${errs})`).assign(names_1.default.errors, (0, codegen_1._)`${names_1.default.vErrors}.length`);
        (0, errors_1.extendErrors)(cxt);
      }, () => cxt.error());
    }
    function checkAsyncKeyword({ schemaEnv }, def) {
      if (def.async && !schemaEnv.$async)
        throw new Error("async keyword in sync schema");
    }
    function useKeyword(gen, keyword, result) {
      if (result === void 0)
        throw new Error(`keyword "${keyword}" failed to compile`);
      return gen.scopeValue("keyword", typeof result == "function" ? { ref: result } : { ref: result, code: (0, codegen_1.stringify)(result) });
    }
    function validSchemaType(schema, schemaType, allowUndefined = false) {
      return !schemaType.length || schemaType.some((st) => st === "array" ? Array.isArray(schema) : st === "object" ? schema && typeof schema == "object" && !Array.isArray(schema) : typeof schema == st || allowUndefined && typeof schema == "undefined");
    }
    exports.validSchemaType = validSchemaType;
    function validateKeywordUsage({ schema, opts, self, errSchemaPath }, def, keyword) {
      if (Array.isArray(def.keyword) ? !def.keyword.includes(keyword) : def.keyword !== keyword) {
        throw new Error("ajv implementation error");
      }
      const deps = def.dependencies;
      if (deps === null || deps === void 0 ? void 0 : deps.some((kwd) => !Object.prototype.hasOwnProperty.call(schema, kwd))) {
        throw new Error(`parent schema must have dependencies of ${keyword}: ${deps.join(",")}`);
      }
      if (def.validateSchema) {
        const valid = def.validateSchema(schema[keyword]);
        if (!valid) {
          const msg = `keyword "${keyword}" value is invalid at path "${errSchemaPath}": ` + self.errorsText(def.validateSchema.errors);
          if (opts.validateSchema === "log")
            self.logger.error(msg);
          else
            throw new Error(msg);
        }
      }
    }
    exports.validateKeywordUsage = validateKeywordUsage;
  }
});

// ../node_modules/ajv/dist/compile/validate/subschema.js
var require_subschema = __commonJS({
  "../node_modules/ajv/dist/compile/validate/subschema.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.extendSubschemaMode = exports.extendSubschemaData = exports.getSubschema = void 0;
    var codegen_1 = require_codegen();
    var util_1 = require_util();
    function getSubschema(it, { keyword, schemaProp, schema, schemaPath, errSchemaPath, topSchemaRef }) {
      if (keyword !== void 0 && schema !== void 0) {
        throw new Error('both "keyword" and "schema" passed, only one allowed');
      }
      if (keyword !== void 0) {
        const sch = it.schema[keyword];
        return schemaProp === void 0 ? {
          schema: sch,
          schemaPath: (0, codegen_1._)`${it.schemaPath}${(0, codegen_1.getProperty)(keyword)}`,
          errSchemaPath: `${it.errSchemaPath}/${keyword}`
        } : {
          schema: sch[schemaProp],
          schemaPath: (0, codegen_1._)`${it.schemaPath}${(0, codegen_1.getProperty)(keyword)}${(0, codegen_1.getProperty)(schemaProp)}`,
          errSchemaPath: `${it.errSchemaPath}/${keyword}/${(0, util_1.escapeFragment)(schemaProp)}`
        };
      }
      if (schema !== void 0) {
        if (schemaPath === void 0 || errSchemaPath === void 0 || topSchemaRef === void 0) {
          throw new Error('"schemaPath", "errSchemaPath" and "topSchemaRef" are required with "schema"');
        }
        return {
          schema,
          schemaPath,
          topSchemaRef,
          errSchemaPath
        };
      }
      throw new Error('either "keyword" or "schema" must be passed');
    }
    exports.getSubschema = getSubschema;
    function extendSubschemaData(subschema, it, { dataProp, dataPropType: dpType, data, dataTypes, propertyName }) {
      if (data !== void 0 && dataProp !== void 0) {
        throw new Error('both "data" and "dataProp" passed, only one allowed');
      }
      const { gen } = it;
      if (dataProp !== void 0) {
        const { errorPath, dataPathArr, opts } = it;
        const nextData = gen.let("data", (0, codegen_1._)`${it.data}${(0, codegen_1.getProperty)(dataProp)}`, true);
        dataContextProps(nextData);
        subschema.errorPath = (0, codegen_1.str)`${errorPath}${(0, util_1.getErrorPath)(dataProp, dpType, opts.jsPropertySyntax)}`;
        subschema.parentDataProperty = (0, codegen_1._)`${dataProp}`;
        subschema.dataPathArr = [...dataPathArr, subschema.parentDataProperty];
      }
      if (data !== void 0) {
        const nextData = data instanceof codegen_1.Name ? data : gen.let("data", data, true);
        dataContextProps(nextData);
        if (propertyName !== void 0)
          subschema.propertyName = propertyName;
      }
      if (dataTypes)
        subschema.dataTypes = dataTypes;
      function dataContextProps(_nextData) {
        subschema.data = _nextData;
        subschema.dataLevel = it.dataLevel + 1;
        subschema.dataTypes = [];
        it.definedProperties = /* @__PURE__ */ new Set();
        subschema.parentData = it.data;
        subschema.dataNames = [...it.dataNames, _nextData];
      }
    }
    exports.extendSubschemaData = extendSubschemaData;
    function extendSubschemaMode(subschema, { jtdDiscriminator, jtdMetadata, compositeRule, createErrors, allErrors }) {
      if (compositeRule !== void 0)
        subschema.compositeRule = compositeRule;
      if (createErrors !== void 0)
        subschema.createErrors = createErrors;
      if (allErrors !== void 0)
        subschema.allErrors = allErrors;
      subschema.jtdDiscriminator = jtdDiscriminator;
      subschema.jtdMetadata = jtdMetadata;
    }
    exports.extendSubschemaMode = extendSubschemaMode;
  }
});

// ../node_modules/fast-deep-equal/index.js
var require_fast_deep_equal = __commonJS({
  "../node_modules/fast-deep-equal/index.js"(exports, module) {
    "use strict";
    module.exports = function equal(a, b) {
      if (a === b) return true;
      if (a && b && typeof a == "object" && typeof b == "object") {
        if (a.constructor !== b.constructor) return false;
        var length, i, keys;
        if (Array.isArray(a)) {
          length = a.length;
          if (length != b.length) return false;
          for (i = length; i-- !== 0; )
            if (!equal(a[i], b[i])) return false;
          return true;
        }
        if (a.constructor === RegExp) return a.source === b.source && a.flags === b.flags;
        if (a.valueOf !== Object.prototype.valueOf) return a.valueOf() === b.valueOf();
        if (a.toString !== Object.prototype.toString) return a.toString() === b.toString();
        keys = Object.keys(a);
        length = keys.length;
        if (length !== Object.keys(b).length) return false;
        for (i = length; i-- !== 0; )
          if (!Object.prototype.hasOwnProperty.call(b, keys[i])) return false;
        for (i = length; i-- !== 0; ) {
          var key = keys[i];
          if (!equal(a[key], b[key])) return false;
        }
        return true;
      }
      return a !== a && b !== b;
    };
  }
});

// ../node_modules/json-schema-traverse/index.js
var require_json_schema_traverse = __commonJS({
  "../node_modules/json-schema-traverse/index.js"(exports, module) {
    "use strict";
    var traverse = module.exports = function(schema, opts, cb) {
      if (typeof opts == "function") {
        cb = opts;
        opts = {};
      }
      cb = opts.cb || cb;
      var pre = typeof cb == "function" ? cb : cb.pre || function() {
      };
      var post = cb.post || function() {
      };
      _traverse(opts, pre, post, schema, "", schema);
    };
    traverse.keywords = {
      additionalItems: true,
      items: true,
      contains: true,
      additionalProperties: true,
      propertyNames: true,
      not: true,
      if: true,
      then: true,
      else: true
    };
    traverse.arrayKeywords = {
      items: true,
      allOf: true,
      anyOf: true,
      oneOf: true
    };
    traverse.propsKeywords = {
      $defs: true,
      definitions: true,
      properties: true,
      patternProperties: true,
      dependencies: true
    };
    traverse.skipKeywords = {
      default: true,
      enum: true,
      const: true,
      required: true,
      maximum: true,
      minimum: true,
      exclusiveMaximum: true,
      exclusiveMinimum: true,
      multipleOf: true,
      maxLength: true,
      minLength: true,
      pattern: true,
      format: true,
      maxItems: true,
      minItems: true,
      uniqueItems: true,
      maxProperties: true,
      minProperties: true
    };
    function _traverse(opts, pre, post, schema, jsonPtr, rootSchema, parentJsonPtr, parentKeyword, parentSchema, keyIndex) {
      if (schema && typeof schema == "object" && !Array.isArray(schema)) {
        pre(schema, jsonPtr, rootSchema, parentJsonPtr, parentKeyword, parentSchema, keyIndex);
        for (var key in schema) {
          var sch = schema[key];
          if (Array.isArray(sch)) {
            if (key in traverse.arrayKeywords) {
              for (var i = 0; i < sch.length; i++)
                _traverse(opts, pre, post, sch[i], jsonPtr + "/" + key + "/" + i, rootSchema, jsonPtr, key, schema, i);
            }
          } else if (key in traverse.propsKeywords) {
            if (sch && typeof sch == "object") {
              for (var prop in sch)
                _traverse(opts, pre, post, sch[prop], jsonPtr + "/" + key + "/" + escapeJsonPtr(prop), rootSchema, jsonPtr, key, schema, prop);
            }
          } else if (key in traverse.keywords || opts.allKeys && !(key in traverse.skipKeywords)) {
            _traverse(opts, pre, post, sch, jsonPtr + "/" + key, rootSchema, jsonPtr, key, schema);
          }
        }
        post(schema, jsonPtr, rootSchema, parentJsonPtr, parentKeyword, parentSchema, keyIndex);
      }
    }
    function escapeJsonPtr(str) {
      return str.replace(/~/g, "~0").replace(/\//g, "~1");
    }
  }
});

// ../node_modules/ajv/dist/compile/resolve.js
var require_resolve = __commonJS({
  "../node_modules/ajv/dist/compile/resolve.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.getSchemaRefs = exports.resolveUrl = exports.normalizeId = exports._getFullPath = exports.getFullPath = exports.inlineRef = void 0;
    var util_1 = require_util();
    var equal = require_fast_deep_equal();
    var traverse = require_json_schema_traverse();
    var SIMPLE_INLINED = /* @__PURE__ */ new Set([
      "type",
      "format",
      "pattern",
      "maxLength",
      "minLength",
      "maxProperties",
      "minProperties",
      "maxItems",
      "minItems",
      "maximum",
      "minimum",
      "uniqueItems",
      "multipleOf",
      "required",
      "enum",
      "const"
    ]);
    function inlineRef(schema, limit = true) {
      if (typeof schema == "boolean")
        return true;
      if (limit === true)
        return !hasRef(schema);
      if (!limit)
        return false;
      return countKeys(schema) <= limit;
    }
    exports.inlineRef = inlineRef;
    var REF_KEYWORDS = /* @__PURE__ */ new Set([
      "$ref",
      "$recursiveRef",
      "$recursiveAnchor",
      "$dynamicRef",
      "$dynamicAnchor"
    ]);
    function hasRef(schema) {
      for (const key in schema) {
        if (REF_KEYWORDS.has(key))
          return true;
        const sch = schema[key];
        if (Array.isArray(sch) && sch.some(hasRef))
          return true;
        if (typeof sch == "object" && hasRef(sch))
          return true;
      }
      return false;
    }
    function countKeys(schema) {
      let count = 0;
      for (const key in schema) {
        if (key === "$ref")
          return Infinity;
        count++;
        if (SIMPLE_INLINED.has(key))
          continue;
        if (typeof schema[key] == "object") {
          (0, util_1.eachItem)(schema[key], (sch) => count += countKeys(sch));
        }
        if (count === Infinity)
          return Infinity;
      }
      return count;
    }
    function getFullPath(resolver, id = "", normalize2) {
      if (normalize2 !== false)
        id = normalizeId(id);
      const p = resolver.parse(id);
      return _getFullPath(resolver, p);
    }
    exports.getFullPath = getFullPath;
    function _getFullPath(resolver, p) {
      const serialized = resolver.serialize(p);
      return serialized.split("#")[0] + "#";
    }
    exports._getFullPath = _getFullPath;
    var TRAILING_SLASH_HASH = /#\/?$/;
    function normalizeId(id) {
      return id ? id.replace(TRAILING_SLASH_HASH, "") : "";
    }
    exports.normalizeId = normalizeId;
    function resolveUrl(resolver, baseId, id) {
      id = normalizeId(id);
      return resolver.resolve(baseId, id);
    }
    exports.resolveUrl = resolveUrl;
    var ANCHOR = /^[a-z_][-a-z0-9._]*$/i;
    function getSchemaRefs(schema, baseId) {
      if (typeof schema == "boolean")
        return {};
      const { schemaId, uriResolver } = this.opts;
      const schId = normalizeId(schema[schemaId] || baseId);
      const baseIds = { "": schId };
      const pathPrefix = getFullPath(uriResolver, schId, false);
      const localRefs = {};
      const schemaRefs = /* @__PURE__ */ new Set();
      traverse(schema, { allKeys: true }, (sch, jsonPtr, _, parentJsonPtr) => {
        if (parentJsonPtr === void 0)
          return;
        const fullPath = pathPrefix + jsonPtr;
        let innerBaseId = baseIds[parentJsonPtr];
        if (typeof sch[schemaId] == "string")
          innerBaseId = addRef.call(this, sch[schemaId]);
        addAnchor.call(this, sch.$anchor);
        addAnchor.call(this, sch.$dynamicAnchor);
        baseIds[jsonPtr] = innerBaseId;
        function addRef(ref) {
          const _resolve = this.opts.uriResolver.resolve;
          ref = normalizeId(innerBaseId ? _resolve(innerBaseId, ref) : ref);
          if (schemaRefs.has(ref))
            throw ambiguos(ref);
          schemaRefs.add(ref);
          let schOrRef = this.refs[ref];
          if (typeof schOrRef == "string")
            schOrRef = this.refs[schOrRef];
          if (typeof schOrRef == "object") {
            checkAmbiguosRef(sch, schOrRef.schema, ref);
          } else if (ref !== normalizeId(fullPath)) {
            if (ref[0] === "#") {
              checkAmbiguosRef(sch, localRefs[ref], ref);
              localRefs[ref] = sch;
            } else {
              this.refs[ref] = fullPath;
            }
          }
          return ref;
        }
        function addAnchor(anchor) {
          if (typeof anchor == "string") {
            if (!ANCHOR.test(anchor))
              throw new Error(`invalid anchor "${anchor}"`);
            addRef.call(this, `#${anchor}`);
          }
        }
      });
      return localRefs;
      function checkAmbiguosRef(sch1, sch2, ref) {
        if (sch2 !== void 0 && !equal(sch1, sch2))
          throw ambiguos(ref);
      }
      function ambiguos(ref) {
        return new Error(`reference "${ref}" resolves to more than one schema`);
      }
    }
    exports.getSchemaRefs = getSchemaRefs;
  }
});

// ../node_modules/ajv/dist/compile/validate/index.js
var require_validate = __commonJS({
  "../node_modules/ajv/dist/compile/validate/index.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.getData = exports.KeywordCxt = exports.validateFunctionCode = void 0;
    var boolSchema_1 = require_boolSchema();
    var dataType_1 = require_dataType();
    var applicability_1 = require_applicability();
    var dataType_2 = require_dataType();
    var defaults_1 = require_defaults();
    var keyword_1 = require_keyword();
    var subschema_1 = require_subschema();
    var codegen_1 = require_codegen();
    var names_1 = require_names();
    var resolve_1 = require_resolve();
    var util_1 = require_util();
    var errors_1 = require_errors();
    function validateFunctionCode(it) {
      if (isSchemaObj(it)) {
        checkKeywords(it);
        if (schemaCxtHasRules(it)) {
          topSchemaObjCode(it);
          return;
        }
      }
      validateFunction(it, () => (0, boolSchema_1.topBoolOrEmptySchema)(it));
    }
    exports.validateFunctionCode = validateFunctionCode;
    function validateFunction({ gen, validateName, schema, schemaEnv, opts }, body) {
      if (opts.code.es5) {
        gen.func(validateName, (0, codegen_1._)`${names_1.default.data}, ${names_1.default.valCxt}`, schemaEnv.$async, () => {
          gen.code((0, codegen_1._)`"use strict"; ${funcSourceUrl(schema, opts)}`);
          destructureValCxtES5(gen, opts);
          gen.code(body);
        });
      } else {
        gen.func(validateName, (0, codegen_1._)`${names_1.default.data}, ${destructureValCxt(opts)}`, schemaEnv.$async, () => gen.code(funcSourceUrl(schema, opts)).code(body));
      }
    }
    function destructureValCxt(opts) {
      return (0, codegen_1._)`{${names_1.default.instancePath}="", ${names_1.default.parentData}, ${names_1.default.parentDataProperty}, ${names_1.default.rootData}=${names_1.default.data}${opts.dynamicRef ? (0, codegen_1._)`, ${names_1.default.dynamicAnchors}={}` : codegen_1.nil}}={}`;
    }
    function destructureValCxtES5(gen, opts) {
      gen.if(names_1.default.valCxt, () => {
        gen.var(names_1.default.instancePath, (0, codegen_1._)`${names_1.default.valCxt}.${names_1.default.instancePath}`);
        gen.var(names_1.default.parentData, (0, codegen_1._)`${names_1.default.valCxt}.${names_1.default.parentData}`);
        gen.var(names_1.default.parentDataProperty, (0, codegen_1._)`${names_1.default.valCxt}.${names_1.default.parentDataProperty}`);
        gen.var(names_1.default.rootData, (0, codegen_1._)`${names_1.default.valCxt}.${names_1.default.rootData}`);
        if (opts.dynamicRef)
          gen.var(names_1.default.dynamicAnchors, (0, codegen_1._)`${names_1.default.valCxt}.${names_1.default.dynamicAnchors}`);
      }, () => {
        gen.var(names_1.default.instancePath, (0, codegen_1._)`""`);
        gen.var(names_1.default.parentData, (0, codegen_1._)`undefined`);
        gen.var(names_1.default.parentDataProperty, (0, codegen_1._)`undefined`);
        gen.var(names_1.default.rootData, names_1.default.data);
        if (opts.dynamicRef)
          gen.var(names_1.default.dynamicAnchors, (0, codegen_1._)`{}`);
      });
    }
    function topSchemaObjCode(it) {
      const { schema, opts, gen } = it;
      validateFunction(it, () => {
        if (opts.$comment && schema.$comment)
          commentKeyword(it);
        checkNoDefault(it);
        gen.let(names_1.default.vErrors, null);
        gen.let(names_1.default.errors, 0);
        if (opts.unevaluated)
          resetEvaluated(it);
        typeAndKeywords(it);
        returnResults(it);
      });
      return;
    }
    function resetEvaluated(it) {
      const { gen, validateName } = it;
      it.evaluated = gen.const("evaluated", (0, codegen_1._)`${validateName}.evaluated`);
      gen.if((0, codegen_1._)`${it.evaluated}.dynamicProps`, () => gen.assign((0, codegen_1._)`${it.evaluated}.props`, (0, codegen_1._)`undefined`));
      gen.if((0, codegen_1._)`${it.evaluated}.dynamicItems`, () => gen.assign((0, codegen_1._)`${it.evaluated}.items`, (0, codegen_1._)`undefined`));
    }
    function funcSourceUrl(schema, opts) {
      const schId = typeof schema == "object" && schema[opts.schemaId];
      return schId && (opts.code.source || opts.code.process) ? (0, codegen_1._)`/*# sourceURL=${schId} */` : codegen_1.nil;
    }
    function subschemaCode(it, valid) {
      if (isSchemaObj(it)) {
        checkKeywords(it);
        if (schemaCxtHasRules(it)) {
          subSchemaObjCode(it, valid);
          return;
        }
      }
      (0, boolSchema_1.boolOrEmptySchema)(it, valid);
    }
    function schemaCxtHasRules({ schema, self }) {
      if (typeof schema == "boolean")
        return !schema;
      for (const key in schema)
        if (self.RULES.all[key])
          return true;
      return false;
    }
    function isSchemaObj(it) {
      return typeof it.schema != "boolean";
    }
    function subSchemaObjCode(it, valid) {
      const { schema, gen, opts } = it;
      if (opts.$comment && schema.$comment)
        commentKeyword(it);
      updateContext(it);
      checkAsyncSchema(it);
      const errsCount = gen.const("_errs", names_1.default.errors);
      typeAndKeywords(it, errsCount);
      gen.var(valid, (0, codegen_1._)`${errsCount} === ${names_1.default.errors}`);
    }
    function checkKeywords(it) {
      (0, util_1.checkUnknownRules)(it);
      checkRefsAndKeywords(it);
    }
    function typeAndKeywords(it, errsCount) {
      if (it.opts.jtd)
        return schemaKeywords(it, [], false, errsCount);
      const types = (0, dataType_1.getSchemaTypes)(it.schema);
      const checkedTypes = (0, dataType_1.coerceAndCheckDataType)(it, types);
      schemaKeywords(it, types, !checkedTypes, errsCount);
    }
    function checkRefsAndKeywords(it) {
      const { schema, errSchemaPath, opts, self } = it;
      if (schema.$ref && opts.ignoreKeywordsWithRef && (0, util_1.schemaHasRulesButRef)(schema, self.RULES)) {
        self.logger.warn(`$ref: keywords ignored in schema at path "${errSchemaPath}"`);
      }
    }
    function checkNoDefault(it) {
      const { schema, opts } = it;
      if (schema.default !== void 0 && opts.useDefaults && opts.strictSchema) {
        (0, util_1.checkStrictMode)(it, "default is ignored in the schema root");
      }
    }
    function updateContext(it) {
      const schId = it.schema[it.opts.schemaId];
      if (schId)
        it.baseId = (0, resolve_1.resolveUrl)(it.opts.uriResolver, it.baseId, schId);
    }
    function checkAsyncSchema(it) {
      if (it.schema.$async && !it.schemaEnv.$async)
        throw new Error("async schema in sync schema");
    }
    function commentKeyword({ gen, schemaEnv, schema, errSchemaPath, opts }) {
      const msg = schema.$comment;
      if (opts.$comment === true) {
        gen.code((0, codegen_1._)`${names_1.default.self}.logger.log(${msg})`);
      } else if (typeof opts.$comment == "function") {
        const schemaPath = (0, codegen_1.str)`${errSchemaPath}/$comment`;
        const rootName = gen.scopeValue("root", { ref: schemaEnv.root });
        gen.code((0, codegen_1._)`${names_1.default.self}.opts.$comment(${msg}, ${schemaPath}, ${rootName}.schema)`);
      }
    }
    function returnResults(it) {
      const { gen, schemaEnv, validateName, ValidationError, opts } = it;
      if (schemaEnv.$async) {
        gen.if((0, codegen_1._)`${names_1.default.errors} === 0`, () => gen.return(names_1.default.data), () => gen.throw((0, codegen_1._)`new ${ValidationError}(${names_1.default.vErrors})`));
      } else {
        gen.assign((0, codegen_1._)`${validateName}.errors`, names_1.default.vErrors);
        if (opts.unevaluated)
          assignEvaluated(it);
        gen.return((0, codegen_1._)`${names_1.default.errors} === 0`);
      }
    }
    function assignEvaluated({ gen, evaluated, props, items }) {
      if (props instanceof codegen_1.Name)
        gen.assign((0, codegen_1._)`${evaluated}.props`, props);
      if (items instanceof codegen_1.Name)
        gen.assign((0, codegen_1._)`${evaluated}.items`, items);
    }
    function schemaKeywords(it, types, typeErrors, errsCount) {
      const { gen, schema, data, allErrors, opts, self } = it;
      const { RULES } = self;
      if (schema.$ref && (opts.ignoreKeywordsWithRef || !(0, util_1.schemaHasRulesButRef)(schema, RULES))) {
        gen.block(() => keywordCode(it, "$ref", RULES.all.$ref.definition));
        return;
      }
      if (!opts.jtd)
        checkStrictTypes(it, types);
      gen.block(() => {
        for (const group of RULES.rules)
          groupKeywords(group);
        groupKeywords(RULES.post);
      });
      function groupKeywords(group) {
        if (!(0, applicability_1.shouldUseGroup)(schema, group))
          return;
        if (group.type) {
          gen.if((0, dataType_2.checkDataType)(group.type, data, opts.strictNumbers));
          iterateKeywords(it, group);
          if (types.length === 1 && types[0] === group.type && typeErrors) {
            gen.else();
            (0, dataType_2.reportTypeError)(it);
          }
          gen.endIf();
        } else {
          iterateKeywords(it, group);
        }
        if (!allErrors)
          gen.if((0, codegen_1._)`${names_1.default.errors} === ${errsCount || 0}`);
      }
    }
    function iterateKeywords(it, group) {
      const { gen, schema, opts: { useDefaults } } = it;
      if (useDefaults)
        (0, defaults_1.assignDefaults)(it, group.type);
      gen.block(() => {
        for (const rule of group.rules) {
          if ((0, applicability_1.shouldUseRule)(schema, rule)) {
            keywordCode(it, rule.keyword, rule.definition, group.type);
          }
        }
      });
    }
    function checkStrictTypes(it, types) {
      if (it.schemaEnv.meta || !it.opts.strictTypes)
        return;
      checkContextTypes(it, types);
      if (!it.opts.allowUnionTypes)
        checkMultipleTypes(it, types);
      checkKeywordTypes(it, it.dataTypes);
    }
    function checkContextTypes(it, types) {
      if (!types.length)
        return;
      if (!it.dataTypes.length) {
        it.dataTypes = types;
        return;
      }
      types.forEach((t) => {
        if (!includesType(it.dataTypes, t)) {
          strictTypesError(it, `type "${t}" not allowed by context "${it.dataTypes.join(",")}"`);
        }
      });
      narrowSchemaTypes(it, types);
    }
    function checkMultipleTypes(it, ts) {
      if (ts.length > 1 && !(ts.length === 2 && ts.includes("null"))) {
        strictTypesError(it, "use allowUnionTypes to allow union type keyword");
      }
    }
    function checkKeywordTypes(it, ts) {
      const rules = it.self.RULES.all;
      for (const keyword in rules) {
        const rule = rules[keyword];
        if (typeof rule == "object" && (0, applicability_1.shouldUseRule)(it.schema, rule)) {
          const { type } = rule.definition;
          if (type.length && !type.some((t) => hasApplicableType(ts, t))) {
            strictTypesError(it, `missing type "${type.join(",")}" for keyword "${keyword}"`);
          }
        }
      }
    }
    function hasApplicableType(schTs, kwdT) {
      return schTs.includes(kwdT) || kwdT === "number" && schTs.includes("integer");
    }
    function includesType(ts, t) {
      return ts.includes(t) || t === "integer" && ts.includes("number");
    }
    function narrowSchemaTypes(it, withTypes) {
      const ts = [];
      for (const t of it.dataTypes) {
        if (includesType(withTypes, t))
          ts.push(t);
        else if (withTypes.includes("integer") && t === "number")
          ts.push("integer");
      }
      it.dataTypes = ts;
    }
    function strictTypesError(it, msg) {
      const schemaPath = it.schemaEnv.baseId + it.errSchemaPath;
      msg += ` at "${schemaPath}" (strictTypes)`;
      (0, util_1.checkStrictMode)(it, msg, it.opts.strictTypes);
    }
    var KeywordCxt = class {
      constructor(it, def, keyword) {
        (0, keyword_1.validateKeywordUsage)(it, def, keyword);
        this.gen = it.gen;
        this.allErrors = it.allErrors;
        this.keyword = keyword;
        this.data = it.data;
        this.schema = it.schema[keyword];
        this.$data = def.$data && it.opts.$data && this.schema && this.schema.$data;
        this.schemaValue = (0, util_1.schemaRefOrVal)(it, this.schema, keyword, this.$data);
        this.schemaType = def.schemaType;
        this.parentSchema = it.schema;
        this.params = {};
        this.it = it;
        this.def = def;
        if (this.$data) {
          this.schemaCode = it.gen.const("vSchema", getData(this.$data, it));
        } else {
          this.schemaCode = this.schemaValue;
          if (!(0, keyword_1.validSchemaType)(this.schema, def.schemaType, def.allowUndefined)) {
            throw new Error(`${keyword} value must be ${JSON.stringify(def.schemaType)}`);
          }
        }
        if ("code" in def ? def.trackErrors : def.errors !== false) {
          this.errsCount = it.gen.const("_errs", names_1.default.errors);
        }
      }
      result(condition, successAction, failAction) {
        this.failResult((0, codegen_1.not)(condition), successAction, failAction);
      }
      failResult(condition, successAction, failAction) {
        this.gen.if(condition);
        if (failAction)
          failAction();
        else
          this.error();
        if (successAction) {
          this.gen.else();
          successAction();
          if (this.allErrors)
            this.gen.endIf();
        } else {
          if (this.allErrors)
            this.gen.endIf();
          else
            this.gen.else();
        }
      }
      pass(condition, failAction) {
        this.failResult((0, codegen_1.not)(condition), void 0, failAction);
      }
      fail(condition) {
        if (condition === void 0) {
          this.error();
          if (!this.allErrors)
            this.gen.if(false);
          return;
        }
        this.gen.if(condition);
        this.error();
        if (this.allErrors)
          this.gen.endIf();
        else
          this.gen.else();
      }
      fail$data(condition) {
        if (!this.$data)
          return this.fail(condition);
        const { schemaCode } = this;
        this.fail((0, codegen_1._)`${schemaCode} !== undefined && (${(0, codegen_1.or)(this.invalid$data(), condition)})`);
      }
      error(append, errorParams, errorPaths) {
        if (errorParams) {
          this.setParams(errorParams);
          this._error(append, errorPaths);
          this.setParams({});
          return;
        }
        this._error(append, errorPaths);
      }
      _error(append, errorPaths) {
        ;
        (append ? errors_1.reportExtraError : errors_1.reportError)(this, this.def.error, errorPaths);
      }
      $dataError() {
        (0, errors_1.reportError)(this, this.def.$dataError || errors_1.keyword$DataError);
      }
      reset() {
        if (this.errsCount === void 0)
          throw new Error('add "trackErrors" to keyword definition');
        (0, errors_1.resetErrorsCount)(this.gen, this.errsCount);
      }
      ok(cond) {
        if (!this.allErrors)
          this.gen.if(cond);
      }
      setParams(obj, assign) {
        if (assign)
          Object.assign(this.params, obj);
        else
          this.params = obj;
      }
      block$data(valid, codeBlock, $dataValid = codegen_1.nil) {
        this.gen.block(() => {
          this.check$data(valid, $dataValid);
          codeBlock();
        });
      }
      check$data(valid = codegen_1.nil, $dataValid = codegen_1.nil) {
        if (!this.$data)
          return;
        const { gen, schemaCode, schemaType, def } = this;
        gen.if((0, codegen_1.or)((0, codegen_1._)`${schemaCode} === undefined`, $dataValid));
        if (valid !== codegen_1.nil)
          gen.assign(valid, true);
        if (schemaType.length || def.validateSchema) {
          gen.elseIf(this.invalid$data());
          this.$dataError();
          if (valid !== codegen_1.nil)
            gen.assign(valid, false);
        }
        gen.else();
      }
      invalid$data() {
        const { gen, schemaCode, schemaType, def, it } = this;
        return (0, codegen_1.or)(wrong$DataType(), invalid$DataSchema());
        function wrong$DataType() {
          if (schemaType.length) {
            if (!(schemaCode instanceof codegen_1.Name))
              throw new Error("ajv implementation error");
            const st = Array.isArray(schemaType) ? schemaType : [schemaType];
            return (0, codegen_1._)`${(0, dataType_2.checkDataTypes)(st, schemaCode, it.opts.strictNumbers, dataType_2.DataType.Wrong)}`;
          }
          return codegen_1.nil;
        }
        function invalid$DataSchema() {
          if (def.validateSchema) {
            const validateSchemaRef = gen.scopeValue("validate$data", { ref: def.validateSchema });
            return (0, codegen_1._)`!${validateSchemaRef}(${schemaCode})`;
          }
          return codegen_1.nil;
        }
      }
      subschema(appl, valid) {
        const subschema = (0, subschema_1.getSubschema)(this.it, appl);
        (0, subschema_1.extendSubschemaData)(subschema, this.it, appl);
        (0, subschema_1.extendSubschemaMode)(subschema, appl);
        const nextContext = { ...this.it, ...subschema, items: void 0, props: void 0 };
        subschemaCode(nextContext, valid);
        return nextContext;
      }
      mergeEvaluated(schemaCxt, toName) {
        const { it, gen } = this;
        if (!it.opts.unevaluated)
          return;
        if (it.props !== true && schemaCxt.props !== void 0) {
          it.props = util_1.mergeEvaluated.props(gen, schemaCxt.props, it.props, toName);
        }
        if (it.items !== true && schemaCxt.items !== void 0) {
          it.items = util_1.mergeEvaluated.items(gen, schemaCxt.items, it.items, toName);
        }
      }
      mergeValidEvaluated(schemaCxt, valid) {
        const { it, gen } = this;
        if (it.opts.unevaluated && (it.props !== true || it.items !== true)) {
          gen.if(valid, () => this.mergeEvaluated(schemaCxt, codegen_1.Name));
          return true;
        }
      }
    };
    exports.KeywordCxt = KeywordCxt;
    function keywordCode(it, keyword, def, ruleType) {
      const cxt = new KeywordCxt(it, def, keyword);
      if ("code" in def) {
        def.code(cxt, ruleType);
      } else if (cxt.$data && def.validate) {
        (0, keyword_1.funcKeywordCode)(cxt, def);
      } else if ("macro" in def) {
        (0, keyword_1.macroKeywordCode)(cxt, def);
      } else if (def.compile || def.validate) {
        (0, keyword_1.funcKeywordCode)(cxt, def);
      }
    }
    var JSON_POINTER = /^\/(?:[^~]|~0|~1)*$/;
    var RELATIVE_JSON_POINTER = /^([0-9]+)(#|\/(?:[^~]|~0|~1)*)?$/;
    function getData($data, { dataLevel, dataNames, dataPathArr }) {
      let jsonPointer;
      let data;
      if ($data === "")
        return names_1.default.rootData;
      if ($data[0] === "/") {
        if (!JSON_POINTER.test($data))
          throw new Error(`Invalid JSON-pointer: ${$data}`);
        jsonPointer = $data;
        data = names_1.default.rootData;
      } else {
        const matches = RELATIVE_JSON_POINTER.exec($data);
        if (!matches)
          throw new Error(`Invalid JSON-pointer: ${$data}`);
        const up = +matches[1];
        jsonPointer = matches[2];
        if (jsonPointer === "#") {
          if (up >= dataLevel)
            throw new Error(errorMsg("property/index", up));
          return dataPathArr[dataLevel - up];
        }
        if (up > dataLevel)
          throw new Error(errorMsg("data", up));
        data = dataNames[dataLevel - up];
        if (!jsonPointer)
          return data;
      }
      let expr = data;
      const segments = jsonPointer.split("/");
      for (const segment of segments) {
        if (segment) {
          data = (0, codegen_1._)`${data}${(0, codegen_1.getProperty)((0, util_1.unescapeJsonPointer)(segment))}`;
          expr = (0, codegen_1._)`${expr} && ${data}`;
        }
      }
      return expr;
      function errorMsg(pointerType, up) {
        return `Cannot access ${pointerType} ${up} levels up, current level is ${dataLevel}`;
      }
    }
    exports.getData = getData;
  }
});

// ../node_modules/ajv/dist/runtime/validation_error.js
var require_validation_error = __commonJS({
  "../node_modules/ajv/dist/runtime/validation_error.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var ValidationError = class extends Error {
      constructor(errors) {
        super("validation failed");
        this.errors = errors;
        this.ajv = this.validation = true;
      }
    };
    exports.default = ValidationError;
  }
});

// ../node_modules/ajv/dist/compile/ref_error.js
var require_ref_error = __commonJS({
  "../node_modules/ajv/dist/compile/ref_error.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var resolve_1 = require_resolve();
    var MissingRefError = class extends Error {
      constructor(resolver, baseId, ref, msg) {
        super(msg || `can't resolve reference ${ref} from id ${baseId}`);
        this.missingRef = (0, resolve_1.resolveUrl)(resolver, baseId, ref);
        this.missingSchema = (0, resolve_1.normalizeId)((0, resolve_1.getFullPath)(resolver, this.missingRef));
      }
    };
    exports.default = MissingRefError;
  }
});

// ../node_modules/ajv/dist/compile/index.js
var require_compile = __commonJS({
  "../node_modules/ajv/dist/compile/index.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.resolveSchema = exports.getCompilingSchema = exports.resolveRef = exports.compileSchema = exports.SchemaEnv = void 0;
    var codegen_1 = require_codegen();
    var validation_error_1 = require_validation_error();
    var names_1 = require_names();
    var resolve_1 = require_resolve();
    var util_1 = require_util();
    var validate_1 = require_validate();
    var SchemaEnv = class {
      constructor(env) {
        var _a;
        this.refs = {};
        this.dynamicAnchors = {};
        let schema;
        if (typeof env.schema == "object")
          schema = env.schema;
        this.schema = env.schema;
        this.schemaId = env.schemaId;
        this.root = env.root || this;
        this.baseId = (_a = env.baseId) !== null && _a !== void 0 ? _a : (0, resolve_1.normalizeId)(schema === null || schema === void 0 ? void 0 : schema[env.schemaId || "$id"]);
        this.schemaPath = env.schemaPath;
        this.localRefs = env.localRefs;
        this.meta = env.meta;
        this.$async = schema === null || schema === void 0 ? void 0 : schema.$async;
        this.refs = {};
      }
    };
    exports.SchemaEnv = SchemaEnv;
    function compileSchema(sch) {
      const _sch = getCompilingSchema.call(this, sch);
      if (_sch)
        return _sch;
      const rootId = (0, resolve_1.getFullPath)(this.opts.uriResolver, sch.root.baseId);
      const { es5, lines } = this.opts.code;
      const { ownProperties } = this.opts;
      const gen = new codegen_1.CodeGen(this.scope, { es5, lines, ownProperties });
      let _ValidationError;
      if (sch.$async) {
        _ValidationError = gen.scopeValue("Error", {
          ref: validation_error_1.default,
          code: (0, codegen_1._)`require("ajv/dist/runtime/validation_error").default`
        });
      }
      const validateName = gen.scopeName("validate");
      sch.validateName = validateName;
      const schemaCxt = {
        gen,
        allErrors: this.opts.allErrors,
        data: names_1.default.data,
        parentData: names_1.default.parentData,
        parentDataProperty: names_1.default.parentDataProperty,
        dataNames: [names_1.default.data],
        dataPathArr: [codegen_1.nil],
        // TODO can its length be used as dataLevel if nil is removed?
        dataLevel: 0,
        dataTypes: [],
        definedProperties: /* @__PURE__ */ new Set(),
        topSchemaRef: gen.scopeValue("schema", this.opts.code.source === true ? { ref: sch.schema, code: (0, codegen_1.stringify)(sch.schema) } : { ref: sch.schema }),
        validateName,
        ValidationError: _ValidationError,
        schema: sch.schema,
        schemaEnv: sch,
        rootId,
        baseId: sch.baseId || rootId,
        schemaPath: codegen_1.nil,
        errSchemaPath: sch.schemaPath || (this.opts.jtd ? "" : "#"),
        errorPath: (0, codegen_1._)`""`,
        opts: this.opts,
        self: this
      };
      let sourceCode;
      try {
        this._compilations.add(sch);
        (0, validate_1.validateFunctionCode)(schemaCxt);
        gen.optimize(this.opts.code.optimize);
        const validateCode = gen.toString();
        sourceCode = `${gen.scopeRefs(names_1.default.scope)}return ${validateCode}`;
        if (this.opts.code.process)
          sourceCode = this.opts.code.process(sourceCode, sch);
        const makeValidate = new Function(`${names_1.default.self}`, `${names_1.default.scope}`, sourceCode);
        const validate2 = makeValidate(this, this.scope.get());
        this.scope.value(validateName, { ref: validate2 });
        validate2.errors = null;
        validate2.schema = sch.schema;
        validate2.schemaEnv = sch;
        if (sch.$async)
          validate2.$async = true;
        if (this.opts.code.source === true) {
          validate2.source = { validateName, validateCode, scopeValues: gen._values };
        }
        if (this.opts.unevaluated) {
          const { props, items } = schemaCxt;
          validate2.evaluated = {
            props: props instanceof codegen_1.Name ? void 0 : props,
            items: items instanceof codegen_1.Name ? void 0 : items,
            dynamicProps: props instanceof codegen_1.Name,
            dynamicItems: items instanceof codegen_1.Name
          };
          if (validate2.source)
            validate2.source.evaluated = (0, codegen_1.stringify)(validate2.evaluated);
        }
        sch.validate = validate2;
        return sch;
      } catch (e) {
        delete sch.validate;
        delete sch.validateName;
        if (sourceCode)
          this.logger.error("Error compiling schema, function code:", sourceCode);
        throw e;
      } finally {
        this._compilations.delete(sch);
      }
    }
    exports.compileSchema = compileSchema;
    function resolveRef(root, baseId, ref) {
      var _a;
      ref = (0, resolve_1.resolveUrl)(this.opts.uriResolver, baseId, ref);
      const schOrFunc = root.refs[ref];
      if (schOrFunc)
        return schOrFunc;
      let _sch = resolve4.call(this, root, ref);
      if (_sch === void 0) {
        const schema = (_a = root.localRefs) === null || _a === void 0 ? void 0 : _a[ref];
        const { schemaId } = this.opts;
        if (schema)
          _sch = new SchemaEnv({ schema, schemaId, root, baseId });
      }
      if (_sch === void 0)
        return;
      return root.refs[ref] = inlineOrCompile.call(this, _sch);
    }
    exports.resolveRef = resolveRef;
    function inlineOrCompile(sch) {
      if ((0, resolve_1.inlineRef)(sch.schema, this.opts.inlineRefs))
        return sch.schema;
      return sch.validate ? sch : compileSchema.call(this, sch);
    }
    function getCompilingSchema(schEnv) {
      for (const sch of this._compilations) {
        if (sameSchemaEnv(sch, schEnv))
          return sch;
      }
    }
    exports.getCompilingSchema = getCompilingSchema;
    function sameSchemaEnv(s1, s2) {
      return s1.schema === s2.schema && s1.root === s2.root && s1.baseId === s2.baseId;
    }
    function resolve4(root, ref) {
      let sch;
      while (typeof (sch = this.refs[ref]) == "string")
        ref = sch;
      return sch || this.schemas[ref] || resolveSchema.call(this, root, ref);
    }
    function resolveSchema(root, ref) {
      const p = this.opts.uriResolver.parse(ref);
      const refPath = (0, resolve_1._getFullPath)(this.opts.uriResolver, p);
      let baseId = (0, resolve_1.getFullPath)(this.opts.uriResolver, root.baseId, void 0);
      if (Object.keys(root.schema).length > 0 && refPath === baseId) {
        return getJsonPointer.call(this, p, root);
      }
      const id = (0, resolve_1.normalizeId)(refPath);
      const schOrRef = this.refs[id] || this.schemas[id];
      if (typeof schOrRef == "string") {
        const sch = resolveSchema.call(this, root, schOrRef);
        if (typeof (sch === null || sch === void 0 ? void 0 : sch.schema) !== "object")
          return;
        return getJsonPointer.call(this, p, sch);
      }
      if (typeof (schOrRef === null || schOrRef === void 0 ? void 0 : schOrRef.schema) !== "object")
        return;
      if (!schOrRef.validate)
        compileSchema.call(this, schOrRef);
      if (id === (0, resolve_1.normalizeId)(ref)) {
        const { schema } = schOrRef;
        const { schemaId } = this.opts;
        const schId = schema[schemaId];
        if (schId)
          baseId = (0, resolve_1.resolveUrl)(this.opts.uriResolver, baseId, schId);
        return new SchemaEnv({ schema, schemaId, root, baseId });
      }
      return getJsonPointer.call(this, p, schOrRef);
    }
    exports.resolveSchema = resolveSchema;
    var PREVENT_SCOPE_CHANGE = /* @__PURE__ */ new Set([
      "properties",
      "patternProperties",
      "enum",
      "dependencies",
      "definitions"
    ]);
    function getJsonPointer(parsedRef, { baseId, schema, root }) {
      var _a;
      if (((_a = parsedRef.fragment) === null || _a === void 0 ? void 0 : _a[0]) !== "/")
        return;
      for (const part of parsedRef.fragment.slice(1).split("/")) {
        if (typeof schema === "boolean")
          return;
        const partSchema = schema[(0, util_1.unescapeFragment)(part)];
        if (partSchema === void 0)
          return;
        schema = partSchema;
        const schId = typeof schema === "object" && schema[this.opts.schemaId];
        if (!PREVENT_SCOPE_CHANGE.has(part) && schId) {
          baseId = (0, resolve_1.resolveUrl)(this.opts.uriResolver, baseId, schId);
        }
      }
      let env;
      if (typeof schema != "boolean" && schema.$ref && !(0, util_1.schemaHasRulesButRef)(schema, this.RULES)) {
        const $ref = (0, resolve_1.resolveUrl)(this.opts.uriResolver, baseId, schema.$ref);
        env = resolveSchema.call(this, root, $ref);
      }
      const { schemaId } = this.opts;
      env = env || new SchemaEnv({ schema, schemaId, root, baseId });
      if (env.schema !== env.root.schema)
        return env;
      return void 0;
    }
  }
});

// ../node_modules/ajv/dist/refs/data.json
var require_data = __commonJS({
  "../node_modules/ajv/dist/refs/data.json"(exports, module) {
    module.exports = {
      $id: "https://raw.githubusercontent.com/ajv-validator/ajv/master/lib/refs/data.json#",
      description: "Meta-schema for $data reference (JSON AnySchema extension proposal)",
      type: "object",
      required: ["$data"],
      properties: {
        $data: {
          type: "string",
          anyOf: [{ format: "relative-json-pointer" }, { format: "json-pointer" }]
        }
      },
      additionalProperties: false
    };
  }
});

// ../node_modules/fast-uri/lib/utils.js
var require_utils = __commonJS({
  "../node_modules/fast-uri/lib/utils.js"(exports, module) {
    "use strict";
    var isUUID = RegExp.prototype.test.bind(/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/iu);
    var isIPv4 = RegExp.prototype.test.bind(/^(?:(?:25[0-5]|2[0-4]\d|1\d{2}|[1-9]\d|\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d{2}|[1-9]\d|\d)$/u);
    var isPort = RegExp.prototype.test.bind(/^\d*$/u);
    var isHexPair = RegExp.prototype.test.bind(/^[\da-f]{2}$/iu);
    var isUnreserved = RegExp.prototype.test.bind(/^[\da-z\-._~]$/iu);
    var isPathCharacter = RegExp.prototype.test.bind(/^[A-Za-z0-9\-._~!$&'()*+,;=:@/]$/u);
    var isQueryFragmentCharacter = RegExp.prototype.test.bind(/^[A-Za-z0-9\-._~!$&'()*+,;=:@/?]$/u);
    var isUserinfoCharacter = RegExp.prototype.test.bind(/^[A-Za-z0-9\-._~!$&'()*+,;=:]$/u);
    var BYTE_HEX = new Array(256);
    {
      const HEX_DIGITS = "0123456789ABCDEF";
      for (let i = 0; i < 256; i++) {
        BYTE_HEX[i] = "%" + HEX_DIGITS[i >> 4] + HEX_DIGITS[i & 15];
      }
    }
    function percentEncodeNonAscii(cp) {
      if (cp < 2048) {
        return BYTE_HEX[192 | cp >> 6] + BYTE_HEX[128 | cp & 63];
      }
      if (cp < 65536) {
        return BYTE_HEX[224 | cp >> 12] + BYTE_HEX[128 | cp >> 6 & 63] + BYTE_HEX[128 | cp & 63];
      }
      return BYTE_HEX[240 | cp >> 18] + BYTE_HEX[128 | cp >> 12 & 63] + BYTE_HEX[128 | cp >> 6 & 63] + BYTE_HEX[128 | cp & 63];
    }
    function stringArrayToHexStripped(input) {
      let acc = "";
      let code = 0;
      let i = 0;
      for (i = 0; i < input.length; i++) {
        code = input[i].charCodeAt(0);
        if (code === 48) {
          continue;
        }
        if (!(code >= 48 && code <= 57 || code >= 65 && code <= 70 || code >= 97 && code <= 102)) {
          return "";
        }
        acc += input[i];
        break;
      }
      for (i += 1; i < input.length; i++) {
        code = input[i].charCodeAt(0);
        if (!(code >= 48 && code <= 57 || code >= 65 && code <= 70 || code >= 97 && code <= 102)) {
          return "";
        }
        acc += input[i];
      }
      return acc;
    }
    var isHextet = RegExp.prototype.test.bind(/^[\dA-Fa-f]{1,4}$/);
    var isIPvFuture = RegExp.prototype.test.bind(/^[vV][\dA-Fa-f]+\.[A-Za-z\d\-._~!$&'()*+,;=:]+$/);
    var isZoneCharacter = RegExp.prototype.test.bind(/^[A-Za-z\d\-._~]$/);
    var nonSimpleDomain = RegExp.prototype.test.bind(/[^!"$&'()*+,\-.;=_`a-z{}~]/u);
    function isZoneIdentifier(zone) {
      if (zone.length === 0) return false;
      for (let i = 0; i < zone.length; i++) {
        if (isZoneCharacter(zone[i])) continue;
        if (zone[i] === "%" && i + 2 < zone.length && isHexPair(zone.slice(i + 1, i + 3))) {
          i += 2;
          continue;
        }
        return false;
      }
      return true;
    }
    function compressIPv6ZeroRun(hextets) {
      let bestStart = -1;
      let bestLength = 0;
      let runStart = -1;
      let runLength = 0;
      for (let i = 0; i < hextets.length; i++) {
        if (hextets[i] === "0") {
          if (runStart === -1) runStart = i;
          runLength++;
          if (runLength > bestLength) {
            bestLength = runLength;
            bestStart = runStart;
          }
        } else {
          runStart = -1;
          runLength = 0;
        }
      }
      if (bestLength < 2) return hextets.join(":");
      const head = hextets.slice(0, bestStart).join(":");
      const tail = hextets.slice(bestStart + bestLength).join(":");
      return head + "::" + tail;
    }
    function normalizeIPv6Address(input) {
      const compression = input.indexOf("::");
      if (compression !== -1 && input.indexOf("::", compression + 1) !== -1) return void 0;
      const left = compression === -1 ? input.split(":") : input.slice(0, compression).split(":");
      const right = compression === -1 ? [] : input.slice(compression + 2).split(":");
      if (compression !== -1) {
        if (left.length === 1 && left[0] === "") left.length = 0;
        if (right.length === 1 && right[0] === "") right.length = 0;
      }
      const parts = left.concat(right);
      let hextetCount = 0;
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        if (part === "") return void 0;
        if (part.indexOf(".") !== -1) {
          if (i !== parts.length - 1 || compression !== -1 && right.length === 0 || !isIPv4(part)) return void 0;
          hextetCount += 2;
          continue;
        }
        if (!isHextet(part)) return void 0;
        parts[i] = parseInt(part, 16).toString(16);
        hextetCount++;
      }
      if (compression === -1) {
        if (hextetCount !== 8) return void 0;
        return compressIPv6ZeroRun(parts);
      }
      if (hextetCount >= 8) return void 0;
      const expanded = parts.slice(0, left.length);
      for (let i = hextetCount; i < 8; i++) expanded.push("0");
      for (let i = left.length; i < parts.length; i++) expanded.push(parts[i]);
      return compressIPv6ZeroRun(expanded);
    }
    function normalizeIPv6(host) {
      const bracketed = host[0] === "[" && host[host.length - 1] === "]";
      const hasBracket = host[0] === "[" || host[host.length - 1] === "]";
      if (hasBracket && !bracketed) return { host, isIPV6: false, error: true };
      let input = bracketed ? host.slice(1, -1) : host;
      if (bracketed && isIPvFuture(input)) {
        input = input.toLowerCase();
        return { host: `[${input}]`, escapedHost: input, isIPV6: false, isIPVFuture: true };
      }
      if (findToken(input, ":") < 2) {
        return { host, isIPV6: false, error: bracketed };
      }
      let zoneIdentifier = "";
      const zoneSeparator = input.indexOf("%");
      if (zoneSeparator !== -1) {
        const separatorLength = input.slice(zoneSeparator, zoneSeparator + 3).toLowerCase() === "%25" ? 3 : 1;
        zoneIdentifier = input.slice(zoneSeparator + separatorLength);
        if (!isZoneIdentifier(zoneIdentifier)) return { host, isIPV6: false, error: true };
        input = input.slice(0, zoneSeparator);
      }
      const address = normalizeIPv6Address(input);
      if (address === void 0) return { host, isIPV6: false, error: true };
      return {
        host: address + (zoneIdentifier ? "%" + zoneIdentifier : ""),
        escapedHost: address + (zoneIdentifier ? "%25" + zoneIdentifier : ""),
        isIPV6: true
      };
    }
    function findToken(str, token) {
      let ind = 0;
      for (let i = 0; i < str.length; i++) {
        if (str[i] === token) ind++;
      }
      return ind;
    }
    function removeDotSegments(path2) {
      let input = path2;
      const output = [];
      let nextSlash = -1;
      let len = 0;
      while (len = input.length) {
        if (len === 1) {
          if (input === ".") {
            break;
          } else if (input === "/") {
            output.push("/");
            break;
          } else {
            output.push(input);
            break;
          }
        } else if (len === 2) {
          if (input[0] === ".") {
            if (input[1] === ".") {
              break;
            } else if (input[1] === "/") {
              input = input.slice(2);
              continue;
            }
          } else if (input[0] === "/") {
            if (input[1] === "." || input[1] === "/") {
              output.push("/");
              break;
            }
          }
        } else if (len === 3) {
          if (input === "/..") {
            if (output.length !== 0) {
              output.pop();
            }
            output.push("/");
            break;
          }
        }
        if (input[0] === ".") {
          if (input[1] === ".") {
            if (input[2] === "/") {
              input = input.slice(3);
              continue;
            }
          } else if (input[1] === "/") {
            input = input.slice(2);
            continue;
          }
        } else if (input[0] === "/") {
          if (input[1] === ".") {
            if (input[2] === "/") {
              input = input.slice(2);
              continue;
            } else if (input[2] === ".") {
              if (input[3] === "/") {
                input = input.slice(3);
                if (output.length !== 0) {
                  output.pop();
                }
                continue;
              }
            }
          }
        }
        if ((nextSlash = input.indexOf("/", 1)) === -1) {
          output.push(input);
          break;
        } else {
          output.push(input.slice(0, nextSlash));
          input = input.slice(nextSlash);
        }
      }
      return output.join("");
    }
    function removeDotSegmentsRelative(path2) {
      if (path2 === "" || path2[0] === "/") {
        return removeDotSegments(path2);
      }
      const segments = path2.split("/");
      const last = segments.length - 1;
      const output = [];
      let trailingDirectory = false;
      for (let i = 0; i <= last; i++) {
        const segment = segments[i];
        if (segment === "." || segment === "..") {
          if (segment === "..") {
            if (output.length !== 0 && output[output.length - 1] !== "..") {
              output.pop();
            } else {
              output.push("..");
            }
          }
          trailingDirectory = i === last;
        } else {
          output.push(segment);
        }
      }
      if (trailingDirectory && output[output.length - 1] !== "..") {
        output.push("");
      }
      if (output.length === 0 || output[0] === "" || output[0].includes(":")) {
        output.unshift(".");
      }
      return output.join("/");
    }
    var HOST_DELIMS = { "@": "%40", "/": "%2F", "?": "%3F", "#": "%23", ":": "%3A" };
    var HOST_DELIM_RE = /[@/?#:]/g;
    var HOST_DELIM_NO_COLON_RE = /[@/?#]/g;
    function reescapeHostDelimiters(host, isIP) {
      const re = isIP ? HOST_DELIM_NO_COLON_RE : HOST_DELIM_RE;
      re.lastIndex = 0;
      return host.replace(re, (ch) => HOST_DELIMS[ch]);
    }
    function normalizePercentEncoding(input, decodeUnreserved = false) {
      if (input.indexOf("%") === -1) {
        return input;
      }
      let output = "";
      for (let i = 0; i < input.length; i++) {
        if (input[i] === "%" && i + 2 < input.length) {
          const hex = input.slice(i + 1, i + 3);
          if (isHexPair(hex)) {
            const normalizedHex = hex.toUpperCase();
            const decoded = String.fromCharCode(parseInt(normalizedHex, 16));
            if (decodeUnreserved && isUnreserved(decoded)) {
              output += decoded;
            } else {
              output += "%" + normalizedHex;
            }
            i += 2;
            continue;
          }
        }
        output += input[i];
      }
      return output;
    }
    function normalizePathEncoding(input) {
      let output = "";
      for (let i = 0; i < input.length; i++) {
        const ch = input[i];
        if (ch === "%" && i + 2 < input.length) {
          const hex = input.slice(i + 1, i + 3);
          if (isHexPair(hex)) {
            const normalizedHex = hex.toUpperCase();
            const decoded = String.fromCharCode(parseInt(normalizedHex, 16));
            if (decoded !== "." && isUnreserved(decoded)) {
              output += decoded;
            } else {
              output += "%" + normalizedHex;
            }
            i += 2;
            continue;
          }
        }
        if (isPathCharacter(ch)) {
          output += ch;
        } else {
          const code = input.charCodeAt(i);
          if (code < 128) {
            output += isEscapeSafe(code) ? ch : BYTE_HEX[code];
          } else if (code < 55296 || code > 57343) {
            output += percentEncodeNonAscii(code);
          } else if (code <= 56319 && i + 1 < input.length) {
            const low = input.charCodeAt(i + 1);
            if (low >= 56320 && low <= 57343) {
              output += percentEncodeNonAscii(65536 + (code - 55296 << 10) + (low - 56320));
              i++;
            } else {
              output += percentEncodeNonAscii(65533);
            }
          } else {
            output += percentEncodeNonAscii(65533);
          }
        }
      }
      return output;
    }
    function serializePathEncoding(input, pathNoScheme = false) {
      let output = "";
      let firstSegment = pathNoScheme && input[0] !== "/";
      for (let i = 0; i < input.length; i++) {
        const ch = input[i];
        if (ch === "%" && i + 2 < input.length) {
          const hex = input.slice(i + 1, i + 3);
          if (isHexPair(hex)) {
            output += "%" + hex.toUpperCase();
            i += 2;
            continue;
          }
        }
        if (ch === "/") {
          firstSegment = false;
        }
        if (isPathCharacter(ch) && (ch !== ":" || !firstSegment)) {
          output += ch;
        } else {
          const code = input.charCodeAt(i);
          if (code < 128) {
            output += BYTE_HEX[code];
          } else if (code < 55296 || code > 57343) {
            output += percentEncodeNonAscii(code);
          } else if (code <= 56319 && i + 1 < input.length) {
            const low = input.charCodeAt(i + 1);
            if (low >= 56320 && low <= 57343) {
              output += percentEncodeNonAscii(65536 + (code - 55296 << 10) + (low - 56320));
              i++;
            } else {
              output += percentEncodeNonAscii(65533);
            }
          } else {
            output += percentEncodeNonAscii(65533);
          }
        }
      }
      return output;
    }
    function encodeComponent(input, isAllowed) {
      let output = "";
      for (let i = 0; i < input.length; i++) {
        const ch = input[i];
        if (ch === "%" && i + 2 < input.length) {
          const hex = input.slice(i + 1, i + 3);
          if (isHexPair(hex)) {
            output += "%" + hex.toUpperCase();
            i += 2;
            continue;
          }
        }
        if (isAllowed(ch)) {
          output += ch;
        } else {
          const code = input.charCodeAt(i);
          if (code < 128) {
            output += BYTE_HEX[code];
          } else if (code < 55296 || code > 57343) {
            output += percentEncodeNonAscii(code);
          } else if (code <= 56319 && i + 1 < input.length) {
            const low = input.charCodeAt(i + 1);
            if (low >= 56320 && low <= 57343) {
              output += percentEncodeNonAscii(65536 + (code - 55296 << 10) + (low - 56320));
              i++;
            } else {
              output += percentEncodeNonAscii(65533);
            }
          } else {
            output += percentEncodeNonAscii(65533);
          }
        }
      }
      return output;
    }
    function encodeUserinfo(input) {
      return encodeComponent(input, isUserinfoCharacter);
    }
    function encodeQuery(input) {
      return encodeComponent(input, isQueryFragmentCharacter);
    }
    function encodeFragment(input) {
      return encodeComponent(input, isQueryFragmentCharacter);
    }
    function isEscapeSafe(cp) {
      return cp >= 48 && cp <= 57 || cp >= 65 && cp <= 90 || cp >= 97 && cp <= 122 || cp === 42 || cp === 43 || cp === 45 || cp === 46 || cp === 47 || cp === 64 || cp === 95;
    }
    function normalizeQueryFragmentEncoding(input) {
      let output = "";
      for (let i = 0; i < input.length; i++) {
        const ch = input[i];
        if (ch === "%" && i + 2 < input.length) {
          const hex = input.slice(i + 1, i + 3);
          if (isHexPair(hex)) {
            const normalizedHex = hex.toUpperCase();
            const decoded = String.fromCharCode(parseInt(normalizedHex, 16));
            if (isUnreserved(decoded)) {
              output += decoded;
            } else {
              output += "%" + normalizedHex;
            }
            i += 2;
            continue;
          }
        }
        if (isQueryFragmentCharacter(ch)) {
          output += ch;
        } else {
          const code = input.charCodeAt(i);
          if (code < 128) {
            output += isEscapeSafe(code) ? ch : BYTE_HEX[code];
          } else if (code < 55296 || code > 57343) {
            output += percentEncodeNonAscii(code);
          } else if (code <= 56319 && i + 1 < input.length) {
            const low = input.charCodeAt(i + 1);
            if (low >= 56320 && low <= 57343) {
              output += percentEncodeNonAscii(65536 + (code - 55296 << 10) + (low - 56320));
              i++;
            } else {
              output += percentEncodeNonAscii(65533);
            }
          } else {
            output += percentEncodeNonAscii(65533);
          }
        }
      }
      return output;
    }
    function escapePreservingEscapes(input) {
      let output = "";
      for (let i = 0; i < input.length; i++) {
        if (input[i] === "%" && i + 2 < input.length) {
          const hex = input.slice(i + 1, i + 3);
          if (isHexPair(hex)) {
            output += "%" + hex.toUpperCase();
            i += 2;
            continue;
          }
        }
        output += escape(input[i]);
      }
      return output;
    }
    function recomposeAuthority(component) {
      const uriTokens = [];
      if (component.userinfo !== void 0) {
        uriTokens.push(encodeUserinfo(component.userinfo));
        uriTokens.push("@");
      }
      if (component.host !== void 0) {
        let host = component.host;
        if (!isIPv4(host)) {
          let ipV6res = normalizeIPv6(host);
          if (ipV6res.isIPV6 !== true && ipV6res.isIPVFuture !== true) {
            host = normalizePercentEncoding(host, true);
            ipV6res = normalizeIPv6(host);
          }
          if (ipV6res.isIPV6 === true || ipV6res.isIPVFuture === true) {
            host = `[${ipV6res.escapedHost}]`;
          } else {
            host = reescapeHostDelimiters(host, false);
          }
        }
        uriTokens.push(host);
      }
      if (typeof component.port === "number" || typeof component.port === "string") {
        const port = String(component.port);
        if (!isPort(port)) {
          throw new TypeError("URI port is malformed.");
        }
        uriTokens.push(":");
        uriTokens.push(port);
      }
      return uriTokens.length ? uriTokens.join("") : void 0;
    }
    module.exports = {
      nonSimpleDomain,
      recomposeAuthority,
      reescapeHostDelimiters,
      normalizePercentEncoding,
      normalizePathEncoding,
      serializePathEncoding,
      normalizeQueryFragmentEncoding,
      encodeUserinfo,
      encodeQuery,
      encodeFragment,
      escapePreservingEscapes,
      removeDotSegments,
      removeDotSegmentsRelative,
      isIPv4,
      isUUID,
      normalizeIPv6,
      stringArrayToHexStripped
    };
  }
});

// ../node_modules/fast-uri/lib/schemes.js
var require_schemes = __commonJS({
  "../node_modules/fast-uri/lib/schemes.js"(exports, module) {
    "use strict";
    var { isUUID } = require_utils();
    var URN_REG = /^([\da-z][\d\-a-z]{0,31}):((?:[\w!$'()*+,\-./:;=@]|%[\da-f]{2})+)$/iu;
    var supportedSchemeNames = (
      /** @type {const} */
      [
        "http",
        "https",
        "ws",
        "wss",
        "urn",
        "urn:uuid"
      ]
    );
    function isValidSchemeName(name) {
      return supportedSchemeNames.indexOf(
        /** @type {*} */
        name
      ) !== -1;
    }
    function wsIsSecure(wsComponent) {
      if (wsComponent.secure === true) {
        return true;
      } else if (wsComponent.secure === false) {
        return false;
      } else if (wsComponent.scheme) {
        return wsComponent.scheme.length === 3 && (wsComponent.scheme[0] === "w" || wsComponent.scheme[0] === "W") && (wsComponent.scheme[1] === "s" || wsComponent.scheme[1] === "S") && (wsComponent.scheme[2] === "s" || wsComponent.scheme[2] === "S");
      } else {
        return false;
      }
    }
    function httpParse(component) {
      if (!component.host) {
        component.error = component.error || "HTTP URIs must have a host.";
      }
      return component;
    }
    function httpSerialize(component) {
      const secure = String(component.scheme).toLowerCase() === "https";
      if (component.port === (secure ? 443 : 80) || component.port === "") {
        component.port = void 0;
      }
      if (!component.path) {
        component.path = "/";
      }
      return component;
    }
    function wsParse(wsComponent) {
      wsComponent.secure = wsIsSecure(wsComponent);
      wsComponent.resourceName = (wsComponent.path || "/") + (wsComponent.query ? "?" + wsComponent.query : "");
      wsComponent.path = void 0;
      wsComponent.query = void 0;
      return wsComponent;
    }
    function wsSerialize(wsComponent) {
      if (wsComponent.port === (wsIsSecure(wsComponent) ? 443 : 80) || wsComponent.port === "") {
        wsComponent.port = void 0;
      }
      if (typeof wsComponent.secure === "boolean") {
        wsComponent.scheme = wsComponent.secure ? "wss" : "ws";
        wsComponent.secure = void 0;
      }
      if (wsComponent.resourceName) {
        const queryIndex = wsComponent.resourceName.indexOf("?");
        const path2 = queryIndex === -1 ? wsComponent.resourceName : wsComponent.resourceName.slice(0, queryIndex);
        wsComponent.path = path2 && path2 !== "/" ? path2 : void 0;
        wsComponent.query = queryIndex === -1 ? void 0 : wsComponent.resourceName.slice(queryIndex + 1);
        wsComponent.resourceName = void 0;
      }
      wsComponent.fragment = void 0;
      return wsComponent;
    }
    function urnParse(urnComponent, options) {
      if (!urnComponent.path) {
        urnComponent.error = "URN can not be parsed";
        return urnComponent;
      }
      const matches = urnComponent.path.match(URN_REG);
      if (matches && matches[0] === urnComponent.path) {
        const scheme = options.scheme || urnComponent.scheme || "urn";
        urnComponent.nid = matches[1].toLowerCase();
        urnComponent.nss = matches[2];
        const urnScheme = `${scheme}:${options.nid || urnComponent.nid}`;
        const schemeHandler = getSchemeHandler(urnScheme);
        urnComponent.path = void 0;
        if (schemeHandler) {
          urnComponent = schemeHandler.parse(urnComponent, options);
        }
      } else {
        urnComponent.error = urnComponent.error || "URN can not be parsed.";
      }
      return urnComponent;
    }
    function urnSerialize(urnComponent, options) {
      if (urnComponent.nid === void 0) {
        throw new Error("URN without nid cannot be serialized");
      }
      const scheme = options.scheme || urnComponent.scheme || "urn";
      const nid = urnComponent.nid.toLowerCase();
      const urnScheme = `${scheme}:${options.nid || nid}`;
      const schemeHandler = getSchemeHandler(urnScheme);
      if (schemeHandler) {
        urnComponent = schemeHandler.serialize(urnComponent, options);
      }
      const uriComponent = urnComponent;
      const nss = urnComponent.nss;
      uriComponent.path = `${nid || options.nid}:${nss}`;
      options.skipEscape = true;
      return uriComponent;
    }
    function urnuuidParse(urnComponent, options) {
      const uuidComponent = urnComponent;
      uuidComponent.uuid = uuidComponent.nss;
      uuidComponent.nss = void 0;
      if (!options.tolerant && (!uuidComponent.uuid || !isUUID(uuidComponent.uuid))) {
        uuidComponent.error = uuidComponent.error || "UUID is not valid.";
      }
      return uuidComponent;
    }
    function urnuuidSerialize(uuidComponent) {
      const urnComponent = uuidComponent;
      urnComponent.nss = (uuidComponent.uuid || "").toLowerCase();
      return urnComponent;
    }
    var http = (
      /** @type {SchemeHandler} */
      {
        scheme: "http",
        domainHost: true,
        parse: httpParse,
        serialize: httpSerialize
      }
    );
    var https = (
      /** @type {SchemeHandler} */
      {
        scheme: "https",
        domainHost: http.domainHost,
        parse: httpParse,
        serialize: httpSerialize
      }
    );
    var ws = (
      /** @type {SchemeHandler} */
      {
        scheme: "ws",
        domainHost: true,
        parse: wsParse,
        serialize: wsSerialize
      }
    );
    var wss = (
      /** @type {SchemeHandler} */
      {
        scheme: "wss",
        domainHost: ws.domainHost,
        parse: ws.parse,
        serialize: ws.serialize
      }
    );
    var urn = (
      /** @type {SchemeHandler} */
      {
        scheme: "urn",
        parse: urnParse,
        serialize: urnSerialize,
        skipNormalize: true
      }
    );
    var urnuuid = (
      /** @type {SchemeHandler} */
      {
        scheme: "urn:uuid",
        parse: urnuuidParse,
        serialize: urnuuidSerialize,
        skipNormalize: true
      }
    );
    var SCHEMES = (
      /** @type {Record<SchemeName, SchemeHandler>} */
      {
        http,
        https,
        ws,
        wss,
        urn,
        "urn:uuid": urnuuid
      }
    );
    Object.setPrototypeOf(SCHEMES, null);
    function getSchemeHandler(scheme) {
      return scheme && (SCHEMES[
        /** @type {SchemeName} */
        scheme
      ] || SCHEMES[
        /** @type {SchemeName} */
        scheme.toLowerCase()
      ]) || void 0;
    }
    module.exports = {
      wsIsSecure,
      SCHEMES,
      isValidSchemeName,
      getSchemeHandler
    };
  }
});

// ../node_modules/fast-uri/index.js
var require_fast_uri = __commonJS({
  "../node_modules/fast-uri/index.js"(exports, module) {
    "use strict";
    var { normalizeIPv6, removeDotSegments, removeDotSegmentsRelative, recomposeAuthority, normalizePercentEncoding, normalizePathEncoding, serializePathEncoding, normalizeQueryFragmentEncoding, encodeQuery, encodeFragment, reescapeHostDelimiters, isIPv4, nonSimpleDomain } = require_utils();
    var { SCHEMES, getSchemeHandler } = require_schemes();
    var VALID_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*$/u;
    var MALFORMED_SCHEME_ERROR = "URI scheme is malformed.";
    var MALFORMED_HOST_ERROR = "URI host is malformed.";
    var FORBIDDEN_DOMAIN_HOST_CHARACTER = /[\0-\x20"#/:<>?@[\\\]^`{|}\x7F]/u;
    function validateScheme(scheme) {
      const stringScheme = String(scheme);
      if (!VALID_SCHEME.test(stringScheme)) {
        throw new TypeError(MALFORMED_SCHEME_ERROR);
      }
      return stringScheme;
    }
    function normalize2(uri, options) {
      if (typeof uri === "string") {
        uri = /** @type {T} */
        normalizeString(uri, options);
      } else if (typeof uri === "object") {
        uri = /** @type {T} */
        parse(serialize(uri, options), options);
      }
      return uri;
    }
    function resolve4(baseURI, relativeURI, options) {
      const schemelessOptions = options ? Object.assign({ scheme: "null" }, options) : { scheme: "null" };
      const {
        parsed: baseParsed,
        malformedAuthorityOrPort: baseMalformed,
        malformedPercentEncoding: baseMalformedPercentEncoding,
        malformedSchemeSpecific: baseMalformedSchemeSpecific,
        malformedHost: baseMalformedHost,
        malformedScheme: baseMalformedScheme
      } = parseWithStatus(baseURI, schemelessOptions);
      const {
        parsed: relativeParsed,
        malformedAuthorityOrPort: relativeMalformed,
        malformedPercentEncoding: relativeMalformedPercentEncoding,
        malformedSchemeSpecific: relativeMalformedSchemeSpecific,
        malformedHost: relativeMalformedHost,
        malformedScheme: relativeMalformedScheme
      } = parseWithStatus(relativeURI, schemelessOptions);
      if (baseMalformed || relativeMalformed || baseMalformedPercentEncoding || relativeMalformedPercentEncoding || baseMalformedSchemeSpecific || relativeMalformedSchemeSpecific || baseMalformedHost || relativeMalformedHost || baseMalformedScheme || relativeMalformedScheme) {
        throw new Error(baseParsed.error || relativeParsed.error || "URI is malformed.");
      }
      const resolved = resolveComponent(baseParsed, relativeParsed, schemelessOptions, true);
      const resolvedSchemeHandler = getSchemeHandler(options && options.scheme || resolved.scheme);
      const resolvedHost = resolved.host;
      const resolvedHostIsIP = resolvedHost !== void 0 && resolvedHost !== "" && (isIPv4(resolvedHost) || normalizeIPv6(resolvedHost).isIPV6);
      if (hasForbiddenDomainHost(resolved, options || {}, resolvedSchemeHandler, resolvedHostIsIP)) {
        throw new Error(MALFORMED_HOST_ERROR);
      }
      canonicalizeHost(resolved, options || {}, resolvedSchemeHandler, resolvedHostIsIP);
      const encodedASCIIHost = resolvedHost && resolvedHost.indexOf("%") !== -1 && !new RegExp("\\P{ASCII}", "u").test(resolvedHost);
      if (resolved.error && !encodedASCIIHost) {
        throw new Error(resolved.error);
      }
      schemelessOptions.skipEscape = true;
      return serialize(resolved, schemelessOptions);
    }
    function resolveComponent(base, relative, options, skipNormalization) {
      const target = {};
      if (!skipNormalization) {
        base = parse(serialize(base, options), options);
        relative = parse(serialize(relative, options), options);
      }
      options = options || {};
      if (!options.tolerant && relative.scheme) {
        target.scheme = relative.scheme;
        target.userinfo = relative.userinfo;
        target.host = relative.host;
        target.port = relative.port;
        target.path = removeDotSegments(relative.path || "");
        target.query = relative.query;
      } else {
        if (relative.userinfo !== void 0 || relative.host !== void 0 || relative.port !== void 0) {
          target.userinfo = relative.userinfo;
          target.host = relative.host;
          target.port = relative.port;
          target.path = removeDotSegments(relative.path || "");
          target.query = relative.query;
        } else {
          if (!relative.path) {
            target.path = base.path;
            if (relative.query !== void 0) {
              target.query = relative.query;
            } else {
              target.query = base.query;
            }
          } else {
            if (relative.path[0] === "/") {
              target.path = removeDotSegments(relative.path);
            } else {
              const baseHasAuthority = base.userinfo !== void 0 || base.host !== void 0 || base.port !== void 0;
              if (baseHasAuthority && !base.path) {
                target.path = "/" + relative.path;
              } else if (!base.path) {
                target.path = relative.path;
              } else {
                target.path = base.path.slice(0, base.path.lastIndexOf("/") + 1) + relative.path;
              }
              target.path = base.scheme === void 0 && !baseHasAuthority && target.path[0] !== "/" ? removeDotSegmentsRelative(target.path) : removeDotSegments(target.path);
            }
            target.query = relative.query;
          }
          target.userinfo = base.userinfo;
          target.host = base.host;
          target.port = base.port;
        }
        target.scheme = base.scheme;
      }
      target.fragment = relative.fragment;
      return target;
    }
    function equal(uriA, uriB, options) {
      const normalizedA = normalizeComparableURI(uriA, options);
      const normalizedB = normalizeComparableURI(uriB, options);
      return normalizedA !== void 0 && normalizedB !== void 0 && normalizedA === normalizedB;
    }
    function serialize(cmpts, opts) {
      const component = {
        host: cmpts.host,
        scheme: cmpts.scheme,
        userinfo: cmpts.userinfo,
        port: cmpts.port,
        path: cmpts.path,
        query: cmpts.query,
        nid: cmpts.nid,
        nss: cmpts.nss,
        uuid: cmpts.uuid,
        fragment: cmpts.fragment,
        reference: cmpts.reference,
        resourceName: cmpts.resourceName,
        secure: cmpts.secure,
        error: ""
      };
      const options = Object.assign({}, opts);
      const uriTokens = [];
      if (component.scheme) {
        component.scheme = validateScheme(component.scheme);
      }
      const schemeHandler = getSchemeHandler(options.scheme || component.scheme);
      if (schemeHandler && schemeHandler.serialize) schemeHandler.serialize(component, options);
      const hasAuthority = component.userinfo !== void 0 || component.host !== void 0 || component.port !== void 0;
      const schemelessReference = (component.scheme === void 0 || options.reference === "suffix") && !hasAuthority;
      const pathNoScheme = !options.skipEscape && schemelessReference;
      if (component.path !== void 0) {
        if (!options.skipEscape) {
          component.path = serializePathEncoding(component.path, pathNoScheme);
        } else {
          component.path = normalizePercentEncoding(component.path);
        }
      }
      if (options.reference !== "suffix" && component.scheme) {
        component.scheme = validateScheme(component.scheme);
        uriTokens.push(component.scheme, ":");
      }
      const authority = recomposeAuthority(component);
      if (authority !== void 0) {
        if (options.reference !== "suffix") {
          uriTokens.push("//");
        }
        uriTokens.push(authority);
        if (component.path && component.path[0] !== "/") {
          uriTokens.push("/");
        }
      }
      if (component.path !== void 0) {
        let s = component.path;
        if (!options.absolutePath && (!schemeHandler || !schemeHandler.absolutePath)) {
          s = schemelessReference && s[0] !== "/" ? removeDotSegmentsRelative(s) : removeDotSegments(s);
        }
        if (schemelessReference) {
          s = serializePathEncoding(s, true);
        }
        if (authority === void 0 && s[0] === "/" && s[1] === "/") {
          s = "/%2F" + s.slice(2);
        }
        uriTokens.push(s);
      }
      if (component.query !== void 0) {
        uriTokens.push("?", encodeQuery(component.query));
      }
      if (component.fragment !== void 0) {
        uriTokens.push("#", encodeFragment(component.fragment));
      }
      return uriTokens.join("");
    }
    var URI_PARSE = /^(?:([^#/:?]+):)?(?:\/\/((?:([^#/?@]*)@)?(\[[^#/?\]]+\]|[^#/:?]*)(?::(\d*))?))?([^#?]*)(?:\?([^#]*))?(?:#((?:.|[\n\r])*))?/u;
    var AUTHORITY_PREFIX = /^(?:[^#/:?]+:)?\/\/([^/?#]*)/;
    var AUTHORITY_INTRODUCER_REGION = /^(?:[^#/:?]+:)?([/\\\t\n\r]*)/;
    function getParseError(parsed, matches) {
      if (matches[2] !== void 0 && parsed.path && parsed.path[0] !== "/") {
        return 'URI path must start with "/" when authority is present.';
      }
      if (typeof parsed.port === "number" && (parsed.port < 0 || parsed.port > 65535)) {
        return "URI port is malformed.";
      }
      return void 0;
    }
    function hasMalformedPercentEncoding(component) {
      if (component === void 0) return false;
      let percent = component.indexOf("%");
      while (percent !== -1) {
        if (percent + 2 >= component.length || !/^[\da-f]{2}$/iu.test(component.slice(percent + 1, percent + 3))) {
          return true;
        }
        percent = component.indexOf("%", percent + 3);
      }
      return false;
    }
    function isIPLiteral(host) {
      return host[0] === "[" && host[host.length - 1] === "]";
    }
    function hasMalformedComponentPercentEncoding(matches) {
      const host = matches[4];
      return hasMalformedPercentEncoding(matches[3]) || host !== void 0 && !isIPLiteral(host) && hasMalformedPercentEncoding(host) || hasMalformedPercentEncoding(matches[6]) || hasMalformedPercentEncoding(matches[7]) || hasMalformedPercentEncoding(matches[8]);
    }
    function canonicalizeHost(parsed, options, schemeHandler, isIP) {
      if (hasForbiddenDomainHost(parsed, options, schemeHandler, isIP)) {
        parsed.error = parsed.error || MALFORMED_HOST_ERROR;
        return true;
      }
      if (!options.unicodeSupport && (!schemeHandler || !schemeHandler.unicodeSupport) && parsed.host && !isIPLiteral(parsed.host) && (options.domainHost || schemeHandler && schemeHandler.domainHost) && isIP === false && nonSimpleDomain(parsed.host)) {
        let url;
        try {
          url = new URL("http://" + parsed.host);
        } catch (e) {
          parsed.error = parsed.error || "Host's domain name can not be converted to ASCII: " + e;
          return true;
        }
        if (!isHostOnlyURL(url)) {
          parsed.error = parsed.error || MALFORMED_HOST_ERROR;
          return true;
        }
        parsed.host = url.hostname;
      }
      return false;
    }
    function hasForbiddenDomainHost(parsed, options, schemeHandler, isIP) {
      return Boolean(
        parsed.host && isIP === false && !isIPLiteral(parsed.host) && (options.domainHost || schemeHandler && schemeHandler.domainHost) && FORBIDDEN_DOMAIN_HOST_CHARACTER.test(parsed.host)
      );
    }
    function isHostOnlyURL(url) {
      return url.username === "" && url.password === "" && url.port === "" && url.pathname === "/" && url.search === "" && url.hash === "" && url.hostname !== "";
    }
    function parseWithStatus(uri, opts) {
      const options = Object.assign({}, opts);
      const parsed = {
        scheme: void 0,
        userinfo: void 0,
        host: "",
        port: void 0,
        path: "",
        query: void 0,
        fragment: void 0
      };
      let malformedAuthorityOrPort = false;
      let malformedPercentEncoding = false;
      let malformedSchemeSpecific = false;
      let malformedHost = false;
      let malformedIPLiteral = false;
      let malformedScheme = false;
      let isIP = false;
      if (options.reference === "suffix") {
        if (options.scheme) {
          uri = options.scheme + ":" + uri;
        } else {
          uri = "//" + uri;
        }
      }
      const authorityMatch = uri.match(AUTHORITY_PREFIX);
      if (authorityMatch !== null && authorityMatch[1].indexOf("\\") !== -1) {
        parsed.error = "URI authority must not contain a literal backslash.";
        malformedAuthorityOrPort = true;
      }
      const introducerMatch = uri.match(AUTHORITY_INTRODUCER_REGION);
      if (introducerMatch !== null) {
        const region = introducerMatch[1];
        const normalizedRegion = region.replace(/[\t\n\r]/g, "");
        if (normalizedRegion.length >= 2) {
          if (normalizedRegion.slice(0, 2) !== "//") {
            parsed.error = parsed.error || "URI authority must not contain a literal backslash.";
            malformedAuthorityOrPort = true;
          } else if (region.length !== normalizedRegion.length) {
            parsed.error = parsed.error || "URI authority introducer must not contain whitespace.";
            malformedAuthorityOrPort = true;
          }
        }
      }
      const matches = uri.match(URI_PARSE);
      if (matches) {
        parsed.scheme = matches[1];
        parsed.userinfo = matches[3];
        parsed.host = matches[4];
        parsed.port = parseInt(matches[5], 10);
        parsed.path = matches[6] || "";
        parsed.query = matches[7];
        parsed.fragment = matches[8];
        if (parsed.scheme !== void 0) {
          if (VALID_SCHEME.test(parsed.scheme)) {
            parsed.scheme = parsed.scheme.toLowerCase();
          } else {
            parsed.error = parsed.error || MALFORMED_SCHEME_ERROR;
            malformedScheme = true;
          }
        }
        malformedPercentEncoding = hasMalformedComponentPercentEncoding(matches);
        if (malformedPercentEncoding) {
          parsed.error = parsed.error || "URI contains malformed percent-encoding.";
        }
        if (isNaN(parsed.port)) {
          parsed.port = matches[5];
        }
        const parseError = getParseError(parsed, matches);
        if (parseError !== void 0) {
          parsed.error = parsed.error || parseError;
          malformedAuthorityOrPort = true;
        }
        if (parsed.host) {
          const ipv4result = isIPv4(parsed.host);
          if (ipv4result === false) {
            const bracketedIPLiteral = isIPLiteral(parsed.host);
            const hasIPLiteralBracket = parsed.host.indexOf("[") !== -1 || parsed.host.indexOf("]") !== -1;
            const ipv6result = normalizeIPv6(parsed.host);
            isIP = ipv6result.isIPV6 || ipv6result.isIPVFuture === true;
            malformedIPLiteral = hasIPLiteralBracket && (!bracketedIPLiteral || ipv6result.error === true);
            parsed.host = isIP ? ipv6result.host : ipv6result.host.toLowerCase();
            if (malformedIPLiteral) {
              parsed.error = parsed.error || MALFORMED_HOST_ERROR;
              malformedAuthorityOrPort = true;
            }
          } else {
            isIP = true;
          }
        }
        if (parsed.scheme === void 0 && parsed.userinfo === void 0 && parsed.host === void 0 && parsed.port === void 0 && parsed.query === void 0 && !parsed.path) {
          parsed.reference = "same-document";
        } else if (parsed.scheme === void 0) {
          parsed.reference = "relative";
        } else if (parsed.fragment === void 0) {
          parsed.reference = "absolute";
        } else {
          parsed.reference = "uri";
        }
        if (options.reference && options.reference !== "suffix" && options.reference !== parsed.reference) {
          parsed.error = parsed.error || "URI is not a " + options.reference + " reference.";
        }
        const schemeHandler = getSchemeHandler(options.scheme || parsed.scheme);
        if (!malformedIPLiteral) {
          malformedHost = canonicalizeHost(parsed, options, schemeHandler, isIP);
        }
        if (uri.indexOf("%") !== -1 && parsed.host !== void 0 && !malformedIPLiteral) {
          let host = isIP ? parsed.host : normalizePercentEncoding(parsed.host, true);
          if (!isIP) {
            host = normalizePercentEncoding(host.toLowerCase());
          }
          parsed.host = isIP || options.scheme !== "null" ? reescapeHostDelimiters(host, isIP) : host;
        }
        if (!schemeHandler || schemeHandler && !schemeHandler.skipNormalize) {
          if (parsed.path) {
            parsed.path = normalizePathEncoding(parsed.path);
          }
          if (parsed.query) {
            parsed.query = normalizeQueryFragmentEncoding(parsed.query);
          }
          if (parsed.fragment) {
            parsed.fragment = normalizeQueryFragmentEncoding(parsed.fragment);
          }
        }
        if (schemeHandler && schemeHandler.parse) {
          schemeHandler.parse(parsed, options);
          if (schemeHandler === SCHEMES.urn && parsed.nid === void 0) {
            malformedSchemeSpecific = true;
          }
        }
      } else {
        parsed.error = parsed.error || "URI can not be parsed.";
      }
      return { parsed, malformedAuthorityOrPort, malformedPercentEncoding, malformedSchemeSpecific, malformedHost, malformedScheme };
    }
    function parse(uri, opts) {
      return parseWithStatus(uri, opts).parsed;
    }
    function normalizeString(uri, opts) {
      return normalizeStringWithStatus(uri, opts).normalized;
    }
    function normalizeStringWithStatus(uri, opts) {
      const { parsed, malformedAuthorityOrPort, malformedPercentEncoding, malformedSchemeSpecific, malformedHost, malformedScheme } = parseWithStatus(uri, opts);
      return {
        normalized: malformedAuthorityOrPort || malformedPercentEncoding || malformedSchemeSpecific || malformedHost || malformedScheme ? uri : serialize(parsed, opts),
        malformedAuthorityOrPort,
        malformedPercentEncoding,
        malformedSchemeSpecific,
        malformedHost,
        malformedScheme
      };
    }
    function normalizeComparableURI(uri, opts) {
      if (typeof uri !== "string" && typeof uri !== "object") {
        return void 0;
      }
      let value;
      try {
        value = typeof uri === "string" ? uri : serialize(uri, opts);
      } catch {
        return void 0;
      }
      const { normalized, malformedAuthorityOrPort, malformedPercentEncoding, malformedSchemeSpecific, malformedHost, malformedScheme } = normalizeStringWithStatus(value, opts);
      return malformedAuthorityOrPort || malformedPercentEncoding || malformedSchemeSpecific || malformedHost || malformedScheme ? void 0 : normalized;
    }
    var fastUri = {
      SCHEMES,
      normalize: normalize2,
      resolve: resolve4,
      resolveComponent,
      equal,
      serialize,
      parse
    };
    module.exports = fastUri;
    module.exports.default = fastUri;
    module.exports.fastUri = fastUri;
  }
});

// ../node_modules/ajv/dist/runtime/uri.js
var require_uri = __commonJS({
  "../node_modules/ajv/dist/runtime/uri.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var uri = require_fast_uri();
    uri.code = 'require("ajv/dist/runtime/uri").default';
    exports.default = uri;
  }
});

// ../node_modules/ajv/dist/core.js
var require_core = __commonJS({
  "../node_modules/ajv/dist/core.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.CodeGen = exports.Name = exports.nil = exports.stringify = exports.str = exports._ = exports.KeywordCxt = void 0;
    var validate_1 = require_validate();
    Object.defineProperty(exports, "KeywordCxt", { enumerable: true, get: function() {
      return validate_1.KeywordCxt;
    } });
    var codegen_1 = require_codegen();
    Object.defineProperty(exports, "_", { enumerable: true, get: function() {
      return codegen_1._;
    } });
    Object.defineProperty(exports, "str", { enumerable: true, get: function() {
      return codegen_1.str;
    } });
    Object.defineProperty(exports, "stringify", { enumerable: true, get: function() {
      return codegen_1.stringify;
    } });
    Object.defineProperty(exports, "nil", { enumerable: true, get: function() {
      return codegen_1.nil;
    } });
    Object.defineProperty(exports, "Name", { enumerable: true, get: function() {
      return codegen_1.Name;
    } });
    Object.defineProperty(exports, "CodeGen", { enumerable: true, get: function() {
      return codegen_1.CodeGen;
    } });
    var validation_error_1 = require_validation_error();
    var ref_error_1 = require_ref_error();
    var rules_1 = require_rules();
    var compile_1 = require_compile();
    var codegen_2 = require_codegen();
    var resolve_1 = require_resolve();
    var dataType_1 = require_dataType();
    var util_1 = require_util();
    var $dataRefSchema = require_data();
    var uri_1 = require_uri();
    var defaultRegExp = (str, flags) => new RegExp(str, flags);
    defaultRegExp.code = "new RegExp";
    var META_IGNORE_OPTIONS = ["removeAdditional", "useDefaults", "coerceTypes"];
    var EXT_SCOPE_NAMES = /* @__PURE__ */ new Set([
      "validate",
      "serialize",
      "parse",
      "wrapper",
      "root",
      "schema",
      "keyword",
      "pattern",
      "formats",
      "validate$data",
      "func",
      "obj",
      "Error"
    ]);
    var removedOptions = {
      errorDataPath: "",
      format: "`validateFormats: false` can be used instead.",
      nullable: '"nullable" keyword is supported by default.',
      jsonPointers: "Deprecated jsPropertySyntax can be used instead.",
      extendRefs: "Deprecated ignoreKeywordsWithRef can be used instead.",
      missingRefs: "Pass empty schema with $id that should be ignored to ajv.addSchema.",
      processCode: "Use option `code: {process: (code, schemaEnv: object) => string}`",
      sourceCode: "Use option `code: {source: true}`",
      strictDefaults: "It is default now, see option `strict`.",
      strictKeywords: "It is default now, see option `strict`.",
      uniqueItems: '"uniqueItems" keyword is always validated.',
      unknownFormats: "Disable strict mode or pass `true` to `ajv.addFormat` (or `formats` option).",
      cache: "Map is used as cache, schema object as key.",
      serialize: "Map is used as cache, schema object as key.",
      ajvErrors: "It is default now."
    };
    var deprecatedOptions = {
      ignoreKeywordsWithRef: "",
      jsPropertySyntax: "",
      unicode: '"minLength"/"maxLength" account for unicode characters by default.'
    };
    var MAX_EXPRESSION = 200;
    function requiredOptions(o) {
      var _a, _b, _c, _d, _e, _f, _g, _h, _j, _k, _l, _m, _o, _p, _q, _r, _s, _t, _u, _v, _w, _x, _y, _z, _0;
      const s = o.strict;
      const _optz = (_a = o.code) === null || _a === void 0 ? void 0 : _a.optimize;
      const optimize = _optz === true || _optz === void 0 ? 1 : _optz || 0;
      const regExp = (_c = (_b = o.code) === null || _b === void 0 ? void 0 : _b.regExp) !== null && _c !== void 0 ? _c : defaultRegExp;
      const uriResolver = (_d = o.uriResolver) !== null && _d !== void 0 ? _d : uri_1.default;
      return {
        strictSchema: (_f = (_e = o.strictSchema) !== null && _e !== void 0 ? _e : s) !== null && _f !== void 0 ? _f : true,
        strictNumbers: (_h = (_g = o.strictNumbers) !== null && _g !== void 0 ? _g : s) !== null && _h !== void 0 ? _h : true,
        strictTypes: (_k = (_j = o.strictTypes) !== null && _j !== void 0 ? _j : s) !== null && _k !== void 0 ? _k : "log",
        strictTuples: (_m = (_l = o.strictTuples) !== null && _l !== void 0 ? _l : s) !== null && _m !== void 0 ? _m : "log",
        strictRequired: (_p = (_o = o.strictRequired) !== null && _o !== void 0 ? _o : s) !== null && _p !== void 0 ? _p : false,
        code: o.code ? { ...o.code, optimize, regExp } : { optimize, regExp },
        loopRequired: (_q = o.loopRequired) !== null && _q !== void 0 ? _q : MAX_EXPRESSION,
        loopEnum: (_r = o.loopEnum) !== null && _r !== void 0 ? _r : MAX_EXPRESSION,
        meta: (_s = o.meta) !== null && _s !== void 0 ? _s : true,
        messages: (_t = o.messages) !== null && _t !== void 0 ? _t : true,
        inlineRefs: (_u = o.inlineRefs) !== null && _u !== void 0 ? _u : true,
        schemaId: (_v = o.schemaId) !== null && _v !== void 0 ? _v : "$id",
        addUsedSchema: (_w = o.addUsedSchema) !== null && _w !== void 0 ? _w : true,
        validateSchema: (_x = o.validateSchema) !== null && _x !== void 0 ? _x : true,
        validateFormats: (_y = o.validateFormats) !== null && _y !== void 0 ? _y : true,
        unicodeRegExp: (_z = o.unicodeRegExp) !== null && _z !== void 0 ? _z : true,
        int32range: (_0 = o.int32range) !== null && _0 !== void 0 ? _0 : true,
        uriResolver
      };
    }
    var Ajv = class {
      constructor(opts = {}) {
        this.schemas = {};
        this.refs = {};
        this.formats = /* @__PURE__ */ Object.create(null);
        this._compilations = /* @__PURE__ */ new Set();
        this._loading = {};
        this._cache = /* @__PURE__ */ new Map();
        opts = this.opts = { ...opts, ...requiredOptions(opts) };
        const { es5, lines } = this.opts.code;
        this.scope = new codegen_2.ValueScope({ scope: {}, prefixes: EXT_SCOPE_NAMES, es5, lines });
        this.logger = getLogger(opts.logger);
        const formatOpt = opts.validateFormats;
        opts.validateFormats = false;
        this.RULES = (0, rules_1.getRules)();
        checkOptions.call(this, removedOptions, opts, "NOT SUPPORTED");
        checkOptions.call(this, deprecatedOptions, opts, "DEPRECATED", "warn");
        this._metaOpts = getMetaSchemaOptions.call(this);
        if (opts.formats)
          addInitialFormats.call(this);
        this._addVocabularies();
        this._addDefaultMetaSchema();
        if (opts.keywords)
          addInitialKeywords.call(this, opts.keywords);
        if (typeof opts.meta == "object")
          this.addMetaSchema(opts.meta);
        addInitialSchemas.call(this);
        opts.validateFormats = formatOpt;
      }
      _addVocabularies() {
        this.addKeyword("$async");
      }
      _addDefaultMetaSchema() {
        const { $data, meta, schemaId } = this.opts;
        let _dataRefSchema = $dataRefSchema;
        if (schemaId === "id") {
          _dataRefSchema = { ...$dataRefSchema };
          _dataRefSchema.id = _dataRefSchema.$id;
          delete _dataRefSchema.$id;
        }
        if (meta && $data)
          this.addMetaSchema(_dataRefSchema, _dataRefSchema[schemaId], false);
      }
      defaultMeta() {
        const { meta, schemaId } = this.opts;
        return this.opts.defaultMeta = typeof meta == "object" ? meta[schemaId] || meta : void 0;
      }
      validate(schemaKeyRef, data) {
        let v;
        if (typeof schemaKeyRef == "string") {
          v = this.getSchema(schemaKeyRef);
          if (!v)
            throw new Error(`no schema with key or ref "${schemaKeyRef}"`);
        } else {
          v = this.compile(schemaKeyRef);
        }
        const valid = v(data);
        if (!("$async" in v))
          this.errors = v.errors;
        return valid;
      }
      compile(schema, _meta) {
        const sch = this._addSchema(schema, _meta);
        return sch.validate || this._compileSchemaEnv(sch);
      }
      compileAsync(schema, meta) {
        if (typeof this.opts.loadSchema != "function") {
          throw new Error("options.loadSchema should be a function");
        }
        const { loadSchema } = this.opts;
        return runCompileAsync.call(this, schema, meta);
        async function runCompileAsync(_schema, _meta) {
          await loadMetaSchema.call(this, _schema.$schema);
          const sch = this._addSchema(_schema, _meta);
          return sch.validate || _compileAsync.call(this, sch);
        }
        async function loadMetaSchema($ref) {
          if ($ref && !this.getSchema($ref)) {
            await runCompileAsync.call(this, { $ref }, true);
          }
        }
        async function _compileAsync(sch) {
          try {
            return this._compileSchemaEnv(sch);
          } catch (e) {
            if (!(e instanceof ref_error_1.default))
              throw e;
            checkLoaded.call(this, e);
            await loadMissingSchema.call(this, e.missingSchema);
            return _compileAsync.call(this, sch);
          }
        }
        function checkLoaded({ missingSchema: ref, missingRef }) {
          if (this.refs[ref]) {
            throw new Error(`AnySchema ${ref} is loaded but ${missingRef} cannot be resolved`);
          }
        }
        async function loadMissingSchema(ref) {
          const _schema = await _loadSchema.call(this, ref);
          if (!this.refs[ref])
            await loadMetaSchema.call(this, _schema.$schema);
          if (!this.refs[ref])
            this.addSchema(_schema, ref, meta);
        }
        async function _loadSchema(ref) {
          const p = this._loading[ref];
          if (p)
            return p;
          try {
            return await (this._loading[ref] = loadSchema(ref));
          } finally {
            delete this._loading[ref];
          }
        }
      }
      // Adds schema to the instance
      addSchema(schema, key, _meta, _validateSchema = this.opts.validateSchema) {
        if (Array.isArray(schema)) {
          for (const sch of schema)
            this.addSchema(sch, void 0, _meta, _validateSchema);
          return this;
        }
        let id;
        if (typeof schema === "object") {
          const { schemaId } = this.opts;
          id = schema[schemaId];
          if (id !== void 0 && typeof id != "string") {
            throw new Error(`schema ${schemaId} must be string`);
          }
        }
        key = (0, resolve_1.normalizeId)(key || id);
        this._checkUnique(key);
        this.schemas[key] = this._addSchema(schema, _meta, key, _validateSchema, true);
        return this;
      }
      // Add schema that will be used to validate other schemas
      // options in META_IGNORE_OPTIONS are alway set to false
      addMetaSchema(schema, key, _validateSchema = this.opts.validateSchema) {
        this.addSchema(schema, key, true, _validateSchema);
        return this;
      }
      //  Validate schema against its meta-schema
      validateSchema(schema, throwOrLogError) {
        if (typeof schema == "boolean")
          return true;
        let $schema;
        $schema = schema.$schema;
        if ($schema !== void 0 && typeof $schema != "string") {
          throw new Error("$schema must be a string");
        }
        $schema = $schema || this.opts.defaultMeta || this.defaultMeta();
        if (!$schema) {
          this.logger.warn("meta-schema not available");
          this.errors = null;
          return true;
        }
        const valid = this.validate($schema, schema);
        if (!valid && throwOrLogError) {
          const message = "schema is invalid: " + this.errorsText();
          if (this.opts.validateSchema === "log")
            this.logger.error(message);
          else
            throw new Error(message);
        }
        return valid;
      }
      // Get compiled schema by `key` or `ref`.
      // (`key` that was passed to `addSchema` or full schema reference - `schema.$id` or resolved id)
      getSchema(keyRef) {
        let sch;
        while (typeof (sch = getSchEnv.call(this, keyRef)) == "string")
          keyRef = sch;
        if (sch === void 0) {
          const { schemaId } = this.opts;
          const root = new compile_1.SchemaEnv({ schema: {}, schemaId });
          sch = compile_1.resolveSchema.call(this, root, keyRef);
          if (!sch)
            return;
          this.refs[keyRef] = sch;
        }
        return sch.validate || this._compileSchemaEnv(sch);
      }
      // Remove cached schema(s).
      // If no parameter is passed all schemas but meta-schemas are removed.
      // If RegExp is passed all schemas with key/id matching pattern but meta-schemas are removed.
      // Even if schema is referenced by other schemas it still can be removed as other schemas have local references.
      removeSchema(schemaKeyRef) {
        if (schemaKeyRef instanceof RegExp) {
          this._removeAllSchemas(this.schemas, schemaKeyRef);
          this._removeAllSchemas(this.refs, schemaKeyRef);
          return this;
        }
        switch (typeof schemaKeyRef) {
          case "undefined":
            this._removeAllSchemas(this.schemas);
            this._removeAllSchemas(this.refs);
            this._cache.clear();
            return this;
          case "string": {
            const sch = getSchEnv.call(this, schemaKeyRef);
            if (typeof sch == "object")
              this._cache.delete(sch.schema);
            delete this.schemas[schemaKeyRef];
            delete this.refs[schemaKeyRef];
            return this;
          }
          case "object": {
            const cacheKey = schemaKeyRef;
            this._cache.delete(cacheKey);
            let id = schemaKeyRef[this.opts.schemaId];
            if (id) {
              id = (0, resolve_1.normalizeId)(id);
              delete this.schemas[id];
              delete this.refs[id];
            }
            return this;
          }
          default:
            throw new Error("ajv.removeSchema: invalid parameter");
        }
      }
      // add "vocabulary" - a collection of keywords
      addVocabulary(definitions) {
        for (const def of definitions)
          this.addKeyword(def);
        return this;
      }
      addKeyword(kwdOrDef, def) {
        let keyword;
        if (typeof kwdOrDef == "string") {
          keyword = kwdOrDef;
          if (typeof def == "object") {
            this.logger.warn("these parameters are deprecated, see docs for addKeyword");
            def.keyword = keyword;
          }
        } else if (typeof kwdOrDef == "object" && def === void 0) {
          def = kwdOrDef;
          keyword = def.keyword;
          if (Array.isArray(keyword) && !keyword.length) {
            throw new Error("addKeywords: keyword must be string or non-empty array");
          }
        } else {
          throw new Error("invalid addKeywords parameters");
        }
        checkKeyword.call(this, keyword, def);
        if (!def) {
          (0, util_1.eachItem)(keyword, (kwd) => addRule.call(this, kwd));
          return this;
        }
        keywordMetaschema.call(this, def);
        const definition = {
          ...def,
          type: (0, dataType_1.getJSONTypes)(def.type),
          schemaType: (0, dataType_1.getJSONTypes)(def.schemaType)
        };
        (0, util_1.eachItem)(keyword, definition.type.length === 0 ? (k) => addRule.call(this, k, definition) : (k) => definition.type.forEach((t) => addRule.call(this, k, definition, t)));
        return this;
      }
      getKeyword(keyword) {
        const rule = this.RULES.all[keyword];
        return typeof rule == "object" ? rule.definition : !!rule;
      }
      // Remove keyword
      removeKeyword(keyword) {
        const { RULES } = this;
        delete RULES.keywords[keyword];
        delete RULES.all[keyword];
        for (const group of RULES.rules) {
          const i = group.rules.findIndex((rule) => rule.keyword === keyword);
          if (i >= 0)
            group.rules.splice(i, 1);
        }
        return this;
      }
      // Add format
      addFormat(name, format2) {
        if (typeof format2 == "string")
          format2 = new RegExp(format2);
        this.formats[name] = format2;
        return this;
      }
      errorsText(errors = this.errors, { separator = ", ", dataVar = "data" } = {}) {
        if (!errors || errors.length === 0)
          return "No errors";
        return errors.map((e) => `${dataVar}${e.instancePath} ${e.message}`).reduce((text, msg) => text + separator + msg);
      }
      $dataMetaSchema(metaSchema, keywordsJsonPointers) {
        const rules = this.RULES.all;
        metaSchema = JSON.parse(JSON.stringify(metaSchema));
        for (const jsonPointer of keywordsJsonPointers) {
          const segments = jsonPointer.split("/").slice(1);
          let keywords = metaSchema;
          for (const seg of segments)
            keywords = keywords[seg];
          for (const key in rules) {
            const rule = rules[key];
            if (typeof rule != "object")
              continue;
            const { $data } = rule.definition;
            const schema = keywords[key];
            if ($data && schema)
              keywords[key] = schemaOrData(schema);
          }
        }
        return metaSchema;
      }
      _removeAllSchemas(schemas, regex) {
        for (const keyRef in schemas) {
          const sch = schemas[keyRef];
          if (!regex || regex.test(keyRef)) {
            if (typeof sch == "string") {
              delete schemas[keyRef];
            } else if (sch && !sch.meta) {
              this._cache.delete(sch.schema);
              delete schemas[keyRef];
            }
          }
        }
      }
      _addSchema(schema, meta, baseId, validateSchema = this.opts.validateSchema, addSchema = this.opts.addUsedSchema) {
        let id;
        const { schemaId } = this.opts;
        if (typeof schema == "object") {
          id = schema[schemaId];
        } else {
          if (this.opts.jtd)
            throw new Error("schema must be object");
          else if (typeof schema != "boolean")
            throw new Error("schema must be object or boolean");
        }
        let sch = this._cache.get(schema);
        if (sch !== void 0)
          return sch;
        baseId = (0, resolve_1.normalizeId)(id || baseId);
        const localRefs = resolve_1.getSchemaRefs.call(this, schema, baseId);
        sch = new compile_1.SchemaEnv({ schema, schemaId, meta, baseId, localRefs });
        this._cache.set(sch.schema, sch);
        if (addSchema && !baseId.startsWith("#")) {
          if (baseId)
            this._checkUnique(baseId);
          this.refs[baseId] = sch;
        }
        if (validateSchema)
          this.validateSchema(schema, true);
        return sch;
      }
      _checkUnique(id) {
        if (this.schemas[id] || this.refs[id]) {
          throw new Error(`schema with key or id "${id}" already exists`);
        }
      }
      _compileSchemaEnv(sch) {
        if (sch.meta)
          this._compileMetaSchema(sch);
        else
          compile_1.compileSchema.call(this, sch);
        if (!sch.validate)
          throw new Error("ajv implementation error");
        return sch.validate;
      }
      _compileMetaSchema(sch) {
        const currentOpts = this.opts;
        this.opts = this._metaOpts;
        try {
          compile_1.compileSchema.call(this, sch);
        } finally {
          this.opts = currentOpts;
        }
      }
    };
    Ajv.ValidationError = validation_error_1.default;
    Ajv.MissingRefError = ref_error_1.default;
    exports.default = Ajv;
    function checkOptions(checkOpts, options, msg, log = "error") {
      for (const key in checkOpts) {
        const opt = key;
        if (opt in options)
          this.logger[log](`${msg}: option ${key}. ${checkOpts[opt]}`);
      }
    }
    function getSchEnv(keyRef) {
      keyRef = (0, resolve_1.normalizeId)(keyRef);
      return this.schemas[keyRef] || this.refs[keyRef];
    }
    function addInitialSchemas() {
      const optsSchemas = this.opts.schemas;
      if (!optsSchemas)
        return;
      if (Array.isArray(optsSchemas))
        this.addSchema(optsSchemas);
      else
        for (const key in optsSchemas)
          this.addSchema(optsSchemas[key], key);
    }
    function addInitialFormats() {
      for (const name in this.opts.formats) {
        const format2 = this.opts.formats[name];
        if (format2)
          this.addFormat(name, format2);
      }
    }
    function addInitialKeywords(defs) {
      if (Array.isArray(defs)) {
        this.addVocabulary(defs);
        return;
      }
      this.logger.warn("keywords option as map is deprecated, pass array");
      for (const keyword in defs) {
        const def = defs[keyword];
        if (!def.keyword)
          def.keyword = keyword;
        this.addKeyword(def);
      }
    }
    function getMetaSchemaOptions() {
      const metaOpts = { ...this.opts };
      for (const opt of META_IGNORE_OPTIONS)
        delete metaOpts[opt];
      return metaOpts;
    }
    var noLogs = { log() {
    }, warn() {
    }, error() {
    } };
    function getLogger(logger) {
      if (logger === false)
        return noLogs;
      if (logger === void 0)
        return console;
      if (logger.log && logger.warn && logger.error)
        return logger;
      throw new Error("logger must implement log, warn and error methods");
    }
    var KEYWORD_NAME = /^[a-z_$][a-z0-9_$:-]*$/i;
    function checkKeyword(keyword, def) {
      const { RULES } = this;
      (0, util_1.eachItem)(keyword, (kwd) => {
        if (RULES.keywords[kwd])
          throw new Error(`Keyword ${kwd} is already defined`);
        if (!KEYWORD_NAME.test(kwd))
          throw new Error(`Keyword ${kwd} has invalid name`);
      });
      if (!def)
        return;
      if (def.$data && !("code" in def || "validate" in def)) {
        throw new Error('$data keyword must have "code" or "validate" function');
      }
    }
    function addRule(keyword, definition, dataType) {
      var _a;
      const post = definition === null || definition === void 0 ? void 0 : definition.post;
      if (dataType && post)
        throw new Error('keyword with "post" flag cannot have "type"');
      const { RULES } = this;
      let ruleGroup = post ? RULES.post : RULES.rules.find(({ type: t }) => t === dataType);
      if (!ruleGroup) {
        ruleGroup = { type: dataType, rules: [] };
        RULES.rules.push(ruleGroup);
      }
      RULES.keywords[keyword] = true;
      if (!definition)
        return;
      const rule = {
        keyword,
        definition: {
          ...definition,
          type: (0, dataType_1.getJSONTypes)(definition.type),
          schemaType: (0, dataType_1.getJSONTypes)(definition.schemaType)
        }
      };
      if (definition.before)
        addBeforeRule.call(this, ruleGroup, rule, definition.before);
      else
        ruleGroup.rules.push(rule);
      RULES.all[keyword] = rule;
      (_a = definition.implements) === null || _a === void 0 ? void 0 : _a.forEach((kwd) => this.addKeyword(kwd));
    }
    function addBeforeRule(ruleGroup, rule, before) {
      const i = ruleGroup.rules.findIndex((_rule) => _rule.keyword === before);
      if (i >= 0) {
        ruleGroup.rules.splice(i, 0, rule);
      } else {
        ruleGroup.rules.push(rule);
        this.logger.warn(`rule ${before} is not defined`);
      }
    }
    function keywordMetaschema(def) {
      let { metaSchema } = def;
      if (metaSchema === void 0)
        return;
      if (def.$data && this.opts.$data)
        metaSchema = schemaOrData(metaSchema);
      def.validateSchema = this.compile(metaSchema, true);
    }
    var $dataRef = {
      $ref: "https://raw.githubusercontent.com/ajv-validator/ajv/master/lib/refs/data.json#"
    };
    function schemaOrData(schema) {
      return { anyOf: [schema, $dataRef] };
    }
  }
});

// ../node_modules/ajv/dist/vocabularies/core/id.js
var require_id = __commonJS({
  "../node_modules/ajv/dist/vocabularies/core/id.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var def = {
      keyword: "id",
      code() {
        throw new Error('NOT SUPPORTED: keyword "id", use "$id" for schema ID');
      }
    };
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/vocabularies/core/ref.js
var require_ref = __commonJS({
  "../node_modules/ajv/dist/vocabularies/core/ref.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.callRef = exports.getValidate = void 0;
    var ref_error_1 = require_ref_error();
    var code_1 = require_code2();
    var codegen_1 = require_codegen();
    var names_1 = require_names();
    var compile_1 = require_compile();
    var util_1 = require_util();
    var def = {
      keyword: "$ref",
      schemaType: "string",
      code(cxt) {
        const { gen, schema: $ref, it } = cxt;
        const { baseId, schemaEnv: env, validateName, opts, self } = it;
        const { root } = env;
        if (($ref === "#" || $ref === "#/") && baseId === root.baseId)
          return callRootRef();
        const schOrEnv = compile_1.resolveRef.call(self, root, baseId, $ref);
        if (schOrEnv === void 0)
          throw new ref_error_1.default(it.opts.uriResolver, baseId, $ref);
        if (schOrEnv instanceof compile_1.SchemaEnv)
          return callValidate(schOrEnv);
        return inlineRefSchema(schOrEnv);
        function callRootRef() {
          if (env === root)
            return callRef(cxt, validateName, env, env.$async);
          const rootName = gen.scopeValue("root", { ref: root });
          return callRef(cxt, (0, codegen_1._)`${rootName}.validate`, root, root.$async);
        }
        function callValidate(sch) {
          const v = getValidate(cxt, sch);
          callRef(cxt, v, sch, sch.$async);
        }
        function inlineRefSchema(sch) {
          const schName = gen.scopeValue("schema", opts.code.source === true ? { ref: sch, code: (0, codegen_1.stringify)(sch) } : { ref: sch });
          const valid = gen.name("valid");
          const schCxt = cxt.subschema({
            schema: sch,
            dataTypes: [],
            schemaPath: codegen_1.nil,
            topSchemaRef: schName,
            errSchemaPath: $ref
          }, valid);
          cxt.mergeEvaluated(schCxt);
          cxt.ok(valid);
        }
      }
    };
    function getValidate(cxt, sch) {
      const { gen } = cxt;
      return sch.validate ? gen.scopeValue("validate", { ref: sch.validate }) : (0, codegen_1._)`${gen.scopeValue("wrapper", { ref: sch })}.validate`;
    }
    exports.getValidate = getValidate;
    function callRef(cxt, v, sch, $async) {
      const { gen, it } = cxt;
      const { allErrors, schemaEnv: env, opts } = it;
      const passCxt = opts.passContext ? names_1.default.this : codegen_1.nil;
      if ($async)
        callAsyncRef();
      else
        callSyncRef();
      function callAsyncRef() {
        if (!env.$async)
          throw new Error("async schema referenced by sync schema");
        const valid = gen.let("valid");
        gen.try(() => {
          gen.code((0, codegen_1._)`await ${(0, code_1.callValidateCode)(cxt, v, passCxt)}`);
          addEvaluatedFrom(v);
          if (!allErrors)
            gen.assign(valid, true);
        }, (e) => {
          gen.if((0, codegen_1._)`!(${e} instanceof ${it.ValidationError})`, () => gen.throw(e));
          addErrorsFrom(e);
          if (!allErrors)
            gen.assign(valid, false);
        });
        cxt.ok(valid);
      }
      function callSyncRef() {
        cxt.result((0, code_1.callValidateCode)(cxt, v, passCxt), () => addEvaluatedFrom(v), () => addErrorsFrom(v));
      }
      function addErrorsFrom(source) {
        const errs = (0, codegen_1._)`${source}.errors`;
        gen.assign(names_1.default.vErrors, (0, codegen_1._)`${names_1.default.vErrors} === null ? ${errs} : ${names_1.default.vErrors}.concat(${errs})`);
        gen.assign(names_1.default.errors, (0, codegen_1._)`${names_1.default.vErrors}.length`);
      }
      function addEvaluatedFrom(source) {
        var _a;
        if (!it.opts.unevaluated)
          return;
        const schEvaluated = (_a = sch === null || sch === void 0 ? void 0 : sch.validate) === null || _a === void 0 ? void 0 : _a.evaluated;
        if (it.props !== true) {
          if (schEvaluated && !schEvaluated.dynamicProps) {
            if (schEvaluated.props !== void 0) {
              it.props = util_1.mergeEvaluated.props(gen, schEvaluated.props, it.props);
            }
          } else {
            const props = gen.var("props", (0, codegen_1._)`${source}.evaluated.props`);
            it.props = util_1.mergeEvaluated.props(gen, props, it.props, codegen_1.Name);
          }
        }
        if (it.items !== true) {
          if (schEvaluated && !schEvaluated.dynamicItems) {
            if (schEvaluated.items !== void 0) {
              it.items = util_1.mergeEvaluated.items(gen, schEvaluated.items, it.items);
            }
          } else {
            const items = gen.var("items", (0, codegen_1._)`${source}.evaluated.items`);
            it.items = util_1.mergeEvaluated.items(gen, items, it.items, codegen_1.Name);
          }
        }
      }
    }
    exports.callRef = callRef;
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/vocabularies/core/index.js
var require_core2 = __commonJS({
  "../node_modules/ajv/dist/vocabularies/core/index.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var id_1 = require_id();
    var ref_1 = require_ref();
    var core = [
      "$schema",
      "$id",
      "$defs",
      "$vocabulary",
      { keyword: "$comment" },
      "definitions",
      id_1.default,
      ref_1.default
    ];
    exports.default = core;
  }
});

// ../node_modules/ajv/dist/vocabularies/validation/limitNumber.js
var require_limitNumber = __commonJS({
  "../node_modules/ajv/dist/vocabularies/validation/limitNumber.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var codegen_1 = require_codegen();
    var ops = codegen_1.operators;
    var KWDs = {
      maximum: { okStr: "<=", ok: ops.LTE, fail: ops.GT },
      minimum: { okStr: ">=", ok: ops.GTE, fail: ops.LT },
      exclusiveMaximum: { okStr: "<", ok: ops.LT, fail: ops.GTE },
      exclusiveMinimum: { okStr: ">", ok: ops.GT, fail: ops.LTE }
    };
    var error = {
      message: ({ keyword, schemaCode }) => (0, codegen_1.str)`must be ${KWDs[keyword].okStr} ${schemaCode}`,
      params: ({ keyword, schemaCode }) => (0, codegen_1._)`{comparison: ${KWDs[keyword].okStr}, limit: ${schemaCode}}`
    };
    var def = {
      keyword: Object.keys(KWDs),
      type: "number",
      schemaType: "number",
      $data: true,
      error,
      code(cxt) {
        const { keyword, data, schemaCode } = cxt;
        cxt.fail$data((0, codegen_1._)`${data} ${KWDs[keyword].fail} ${schemaCode} || isNaN(${data})`);
      }
    };
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/vocabularies/validation/multipleOf.js
var require_multipleOf = __commonJS({
  "../node_modules/ajv/dist/vocabularies/validation/multipleOf.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var codegen_1 = require_codegen();
    var error = {
      message: ({ schemaCode }) => (0, codegen_1.str)`must be multiple of ${schemaCode}`,
      params: ({ schemaCode }) => (0, codegen_1._)`{multipleOf: ${schemaCode}}`
    };
    var def = {
      keyword: "multipleOf",
      type: "number",
      schemaType: "number",
      $data: true,
      error,
      code(cxt) {
        const { gen, data, schemaCode, it } = cxt;
        const prec = it.opts.multipleOfPrecision;
        const res = gen.let("res");
        const invalid = prec ? (0, codegen_1._)`Math.abs(Math.round(${res}) - ${res}) > 1e-${prec}` : (0, codegen_1._)`${res} !== parseInt(${res})`;
        cxt.fail$data((0, codegen_1._)`(${schemaCode} === 0 || (${res} = ${data}/${schemaCode}, ${invalid}))`);
      }
    };
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/runtime/ucs2length.js
var require_ucs2length = __commonJS({
  "../node_modules/ajv/dist/runtime/ucs2length.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    function ucs2length(str) {
      const len = str.length;
      let length = 0;
      let pos = 0;
      let value;
      while (pos < len) {
        length++;
        value = str.charCodeAt(pos++);
        if (value >= 55296 && value <= 56319 && pos < len) {
          value = str.charCodeAt(pos);
          if ((value & 64512) === 56320)
            pos++;
        }
      }
      return length;
    }
    exports.default = ucs2length;
    ucs2length.code = 'require("ajv/dist/runtime/ucs2length").default';
  }
});

// ../node_modules/ajv/dist/vocabularies/validation/limitLength.js
var require_limitLength = __commonJS({
  "../node_modules/ajv/dist/vocabularies/validation/limitLength.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var codegen_1 = require_codegen();
    var util_1 = require_util();
    var ucs2length_1 = require_ucs2length();
    var error = {
      message({ keyword, schemaCode }) {
        const comp = keyword === "maxLength" ? "more" : "fewer";
        return (0, codegen_1.str)`must NOT have ${comp} than ${schemaCode} characters`;
      },
      params: ({ schemaCode }) => (0, codegen_1._)`{limit: ${schemaCode}}`
    };
    var def = {
      keyword: ["maxLength", "minLength"],
      type: "string",
      schemaType: "number",
      $data: true,
      error,
      code(cxt) {
        const { keyword, data, schemaCode, it } = cxt;
        const op = keyword === "maxLength" ? codegen_1.operators.GT : codegen_1.operators.LT;
        const len = it.opts.unicode === false ? (0, codegen_1._)`${data}.length` : (0, codegen_1._)`${(0, util_1.useFunc)(cxt.gen, ucs2length_1.default)}(${data})`;
        cxt.fail$data((0, codegen_1._)`${len} ${op} ${schemaCode}`);
      }
    };
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/vocabularies/validation/pattern.js
var require_pattern = __commonJS({
  "../node_modules/ajv/dist/vocabularies/validation/pattern.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var code_1 = require_code2();
    var util_1 = require_util();
    var codegen_1 = require_codegen();
    var error = {
      message: ({ schemaCode }) => (0, codegen_1.str)`must match pattern "${schemaCode}"`,
      params: ({ schemaCode }) => (0, codegen_1._)`{pattern: ${schemaCode}}`
    };
    var def = {
      keyword: "pattern",
      type: "string",
      schemaType: "string",
      $data: true,
      error,
      code(cxt) {
        const { gen, data, $data, schema, schemaCode, it } = cxt;
        const u = it.opts.unicodeRegExp ? "u" : "";
        if ($data) {
          const { regExp } = it.opts.code;
          const regExpCode = regExp.code === "new RegExp" ? (0, codegen_1._)`new RegExp` : (0, util_1.useFunc)(gen, regExp);
          const valid = gen.let("valid");
          gen.try(() => gen.assign(valid, (0, codegen_1._)`${regExpCode}(${schemaCode}, ${u}).test(${data})`), () => gen.assign(valid, false));
          cxt.fail$data((0, codegen_1._)`!${valid}`);
        } else {
          const regExp = (0, code_1.usePattern)(cxt, schema);
          cxt.fail$data((0, codegen_1._)`!${regExp}.test(${data})`);
        }
      }
    };
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/vocabularies/validation/limitProperties.js
var require_limitProperties = __commonJS({
  "../node_modules/ajv/dist/vocabularies/validation/limitProperties.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var codegen_1 = require_codegen();
    var error = {
      message({ keyword, schemaCode }) {
        const comp = keyword === "maxProperties" ? "more" : "fewer";
        return (0, codegen_1.str)`must NOT have ${comp} than ${schemaCode} properties`;
      },
      params: ({ schemaCode }) => (0, codegen_1._)`{limit: ${schemaCode}}`
    };
    var def = {
      keyword: ["maxProperties", "minProperties"],
      type: "object",
      schemaType: "number",
      $data: true,
      error,
      code(cxt) {
        const { keyword, data, schemaCode } = cxt;
        const op = keyword === "maxProperties" ? codegen_1.operators.GT : codegen_1.operators.LT;
        cxt.fail$data((0, codegen_1._)`Object.keys(${data}).length ${op} ${schemaCode}`);
      }
    };
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/vocabularies/validation/required.js
var require_required = __commonJS({
  "../node_modules/ajv/dist/vocabularies/validation/required.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var code_1 = require_code2();
    var codegen_1 = require_codegen();
    var util_1 = require_util();
    var error = {
      message: ({ params: { missingProperty } }) => (0, codegen_1.str)`must have required property '${missingProperty}'`,
      params: ({ params: { missingProperty } }) => (0, codegen_1._)`{missingProperty: ${missingProperty}}`
    };
    var def = {
      keyword: "required",
      type: "object",
      schemaType: "array",
      $data: true,
      error,
      code(cxt) {
        const { gen, schema, schemaCode, data, $data, it } = cxt;
        const { opts } = it;
        if (!$data && schema.length === 0)
          return;
        const useLoop = schema.length >= opts.loopRequired;
        if (it.allErrors)
          allErrorsMode();
        else
          exitOnErrorMode();
        if (opts.strictRequired) {
          const props = cxt.parentSchema.properties;
          const { definedProperties } = cxt.it;
          for (const requiredKey of schema) {
            if ((props === null || props === void 0 ? void 0 : props[requiredKey]) === void 0 && !definedProperties.has(requiredKey)) {
              const schemaPath = it.schemaEnv.baseId + it.errSchemaPath;
              const msg = `required property "${requiredKey}" is not defined at "${schemaPath}" (strictRequired)`;
              (0, util_1.checkStrictMode)(it, msg, it.opts.strictRequired);
            }
          }
        }
        function allErrorsMode() {
          if (useLoop || $data) {
            cxt.block$data(codegen_1.nil, loopAllRequired);
          } else {
            for (const prop of schema) {
              (0, code_1.checkReportMissingProp)(cxt, prop);
            }
          }
        }
        function exitOnErrorMode() {
          const missing = gen.let("missing");
          if (useLoop || $data) {
            const valid = gen.let("valid", true);
            cxt.block$data(valid, () => loopUntilMissing(missing, valid));
            cxt.ok(valid);
          } else {
            gen.if((0, code_1.checkMissingProp)(cxt, schema, missing));
            (0, code_1.reportMissingProp)(cxt, missing);
            gen.else();
          }
        }
        function loopAllRequired() {
          gen.forOf("prop", schemaCode, (prop) => {
            cxt.setParams({ missingProperty: prop });
            gen.if((0, code_1.noPropertyInData)(gen, data, prop, opts.ownProperties), () => cxt.error());
          });
        }
        function loopUntilMissing(missing, valid) {
          cxt.setParams({ missingProperty: missing });
          gen.forOf(missing, schemaCode, () => {
            gen.assign(valid, (0, code_1.propertyInData)(gen, data, missing, opts.ownProperties));
            gen.if((0, codegen_1.not)(valid), () => {
              cxt.error();
              gen.break();
            });
          }, codegen_1.nil);
        }
      }
    };
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/vocabularies/validation/limitItems.js
var require_limitItems = __commonJS({
  "../node_modules/ajv/dist/vocabularies/validation/limitItems.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var codegen_1 = require_codegen();
    var error = {
      message({ keyword, schemaCode }) {
        const comp = keyword === "maxItems" ? "more" : "fewer";
        return (0, codegen_1.str)`must NOT have ${comp} than ${schemaCode} items`;
      },
      params: ({ schemaCode }) => (0, codegen_1._)`{limit: ${schemaCode}}`
    };
    var def = {
      keyword: ["maxItems", "minItems"],
      type: "array",
      schemaType: "number",
      $data: true,
      error,
      code(cxt) {
        const { keyword, data, schemaCode } = cxt;
        const op = keyword === "maxItems" ? codegen_1.operators.GT : codegen_1.operators.LT;
        cxt.fail$data((0, codegen_1._)`${data}.length ${op} ${schemaCode}`);
      }
    };
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/runtime/equal.js
var require_equal = __commonJS({
  "../node_modules/ajv/dist/runtime/equal.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var equal = require_fast_deep_equal();
    equal.code = 'require("ajv/dist/runtime/equal").default';
    exports.default = equal;
  }
});

// ../node_modules/ajv/dist/vocabularies/validation/uniqueItems.js
var require_uniqueItems = __commonJS({
  "../node_modules/ajv/dist/vocabularies/validation/uniqueItems.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var dataType_1 = require_dataType();
    var codegen_1 = require_codegen();
    var util_1 = require_util();
    var equal_1 = require_equal();
    var error = {
      message: ({ params: { i, j } }) => (0, codegen_1.str)`must NOT have duplicate items (items ## ${j} and ${i} are identical)`,
      params: ({ params: { i, j } }) => (0, codegen_1._)`{i: ${i}, j: ${j}}`
    };
    var def = {
      keyword: "uniqueItems",
      type: "array",
      schemaType: "boolean",
      $data: true,
      error,
      code(cxt) {
        const { gen, data, $data, schema, parentSchema, schemaCode, it } = cxt;
        if (!$data && !schema)
          return;
        const valid = gen.let("valid");
        const itemTypes = parentSchema.items ? (0, dataType_1.getSchemaTypes)(parentSchema.items) : [];
        cxt.block$data(valid, validateUniqueItems, (0, codegen_1._)`${schemaCode} === false`);
        cxt.ok(valid);
        function validateUniqueItems() {
          const i = gen.let("i", (0, codegen_1._)`${data}.length`);
          const j = gen.let("j");
          cxt.setParams({ i, j });
          gen.assign(valid, true);
          gen.if((0, codegen_1._)`${i} > 1`, () => (canOptimize() ? loopN : loopN2)(i, j));
        }
        function canOptimize() {
          return itemTypes.length > 0 && !itemTypes.some((t) => t === "object" || t === "array");
        }
        function loopN(i, j) {
          const item = gen.name("item");
          const wrongType = (0, dataType_1.checkDataTypes)(itemTypes, item, it.opts.strictNumbers, dataType_1.DataType.Wrong);
          const indices = gen.const("indices", (0, codegen_1._)`{}`);
          gen.for((0, codegen_1._)`;${i}--;`, () => {
            gen.let(item, (0, codegen_1._)`${data}[${i}]`);
            gen.if(wrongType, (0, codegen_1._)`continue`);
            if (itemTypes.length > 1)
              gen.if((0, codegen_1._)`typeof ${item} == "string"`, (0, codegen_1._)`${item} += "_"`);
            gen.if((0, codegen_1._)`typeof ${indices}[${item}] == "number"`, () => {
              gen.assign(j, (0, codegen_1._)`${indices}[${item}]`);
              cxt.error();
              gen.assign(valid, false).break();
            }).code((0, codegen_1._)`${indices}[${item}] = ${i}`);
          });
        }
        function loopN2(i, j) {
          const eql = (0, util_1.useFunc)(gen, equal_1.default);
          const outer = gen.name("outer");
          gen.label(outer).for((0, codegen_1._)`;${i}--;`, () => gen.for((0, codegen_1._)`${j} = ${i}; ${j}--;`, () => gen.if((0, codegen_1._)`${eql}(${data}[${i}], ${data}[${j}])`, () => {
            cxt.error();
            gen.assign(valid, false).break(outer);
          })));
        }
      }
    };
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/vocabularies/validation/const.js
var require_const = __commonJS({
  "../node_modules/ajv/dist/vocabularies/validation/const.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var codegen_1 = require_codegen();
    var util_1 = require_util();
    var equal_1 = require_equal();
    var error = {
      message: "must be equal to constant",
      params: ({ schemaCode }) => (0, codegen_1._)`{allowedValue: ${schemaCode}}`
    };
    var def = {
      keyword: "const",
      $data: true,
      error,
      code(cxt) {
        const { gen, data, $data, schemaCode, schema } = cxt;
        if ($data || schema && typeof schema == "object") {
          cxt.fail$data((0, codegen_1._)`!${(0, util_1.useFunc)(gen, equal_1.default)}(${data}, ${schemaCode})`);
        } else {
          cxt.fail((0, codegen_1._)`${schema} !== ${data}`);
        }
      }
    };
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/vocabularies/validation/enum.js
var require_enum = __commonJS({
  "../node_modules/ajv/dist/vocabularies/validation/enum.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var codegen_1 = require_codegen();
    var util_1 = require_util();
    var equal_1 = require_equal();
    var error = {
      message: "must be equal to one of the allowed values",
      params: ({ schemaCode }) => (0, codegen_1._)`{allowedValues: ${schemaCode}}`
    };
    var def = {
      keyword: "enum",
      schemaType: "array",
      $data: true,
      error,
      code(cxt) {
        const { gen, data, $data, schema, schemaCode, it } = cxt;
        if (!$data && schema.length === 0)
          throw new Error("enum must have non-empty array");
        const useLoop = schema.length >= it.opts.loopEnum;
        let eql;
        const getEql = () => eql !== null && eql !== void 0 ? eql : eql = (0, util_1.useFunc)(gen, equal_1.default);
        let valid;
        if (useLoop || $data) {
          valid = gen.let("valid");
          cxt.block$data(valid, loopEnum);
        } else {
          if (!Array.isArray(schema))
            throw new Error("ajv implementation error");
          const vSchema = gen.const("vSchema", schemaCode);
          valid = (0, codegen_1.or)(...schema.map((_x, i) => equalCode(vSchema, i)));
        }
        cxt.pass(valid);
        function loopEnum() {
          gen.assign(valid, false);
          gen.forOf("v", schemaCode, (v) => gen.if((0, codegen_1._)`${getEql()}(${data}, ${v})`, () => gen.assign(valid, true).break()));
        }
        function equalCode(vSchema, i) {
          const sch = schema[i];
          return typeof sch === "object" && sch !== null ? (0, codegen_1._)`${getEql()}(${data}, ${vSchema}[${i}])` : (0, codegen_1._)`${data} === ${sch}`;
        }
      }
    };
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/vocabularies/validation/index.js
var require_validation = __commonJS({
  "../node_modules/ajv/dist/vocabularies/validation/index.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var limitNumber_1 = require_limitNumber();
    var multipleOf_1 = require_multipleOf();
    var limitLength_1 = require_limitLength();
    var pattern_1 = require_pattern();
    var limitProperties_1 = require_limitProperties();
    var required_1 = require_required();
    var limitItems_1 = require_limitItems();
    var uniqueItems_1 = require_uniqueItems();
    var const_1 = require_const();
    var enum_1 = require_enum();
    var validation = [
      // number
      limitNumber_1.default,
      multipleOf_1.default,
      // string
      limitLength_1.default,
      pattern_1.default,
      // object
      limitProperties_1.default,
      required_1.default,
      // array
      limitItems_1.default,
      uniqueItems_1.default,
      // any
      { keyword: "type", schemaType: ["string", "array"] },
      { keyword: "nullable", schemaType: "boolean" },
      const_1.default,
      enum_1.default
    ];
    exports.default = validation;
  }
});

// ../node_modules/ajv/dist/vocabularies/applicator/additionalItems.js
var require_additionalItems = __commonJS({
  "../node_modules/ajv/dist/vocabularies/applicator/additionalItems.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.validateAdditionalItems = void 0;
    var codegen_1 = require_codegen();
    var util_1 = require_util();
    var error = {
      message: ({ params: { len } }) => (0, codegen_1.str)`must NOT have more than ${len} items`,
      params: ({ params: { len } }) => (0, codegen_1._)`{limit: ${len}}`
    };
    var def = {
      keyword: "additionalItems",
      type: "array",
      schemaType: ["boolean", "object"],
      before: "uniqueItems",
      error,
      code(cxt) {
        const { parentSchema, it } = cxt;
        const { items } = parentSchema;
        if (!Array.isArray(items)) {
          (0, util_1.checkStrictMode)(it, '"additionalItems" is ignored when "items" is not an array of schemas');
          return;
        }
        validateAdditionalItems(cxt, items);
      }
    };
    function validateAdditionalItems(cxt, items) {
      const { gen, schema, data, keyword, it } = cxt;
      it.items = true;
      const len = gen.const("len", (0, codegen_1._)`${data}.length`);
      if (schema === false) {
        cxt.setParams({ len: items.length });
        cxt.pass((0, codegen_1._)`${len} <= ${items.length}`);
      } else if (typeof schema == "object" && !(0, util_1.alwaysValidSchema)(it, schema)) {
        const valid = gen.var("valid", (0, codegen_1._)`${len} <= ${items.length}`);
        gen.if((0, codegen_1.not)(valid), () => validateItems(valid));
        cxt.ok(valid);
      }
      function validateItems(valid) {
        gen.forRange("i", items.length, len, (i) => {
          cxt.subschema({ keyword, dataProp: i, dataPropType: util_1.Type.Num }, valid);
          if (!it.allErrors)
            gen.if((0, codegen_1.not)(valid), () => gen.break());
        });
      }
    }
    exports.validateAdditionalItems = validateAdditionalItems;
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/vocabularies/applicator/items.js
var require_items = __commonJS({
  "../node_modules/ajv/dist/vocabularies/applicator/items.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.validateTuple = void 0;
    var codegen_1 = require_codegen();
    var util_1 = require_util();
    var code_1 = require_code2();
    var def = {
      keyword: "items",
      type: "array",
      schemaType: ["object", "array", "boolean"],
      before: "uniqueItems",
      code(cxt) {
        const { schema, it } = cxt;
        if (Array.isArray(schema))
          return validateTuple(cxt, "additionalItems", schema);
        it.items = true;
        if ((0, util_1.alwaysValidSchema)(it, schema))
          return;
        cxt.ok((0, code_1.validateArray)(cxt));
      }
    };
    function validateTuple(cxt, extraItems, schArr = cxt.schema) {
      const { gen, parentSchema, data, keyword, it } = cxt;
      checkStrictTuple(parentSchema);
      if (it.opts.unevaluated && schArr.length && it.items !== true) {
        it.items = util_1.mergeEvaluated.items(gen, schArr.length, it.items);
      }
      const valid = gen.name("valid");
      const len = gen.const("len", (0, codegen_1._)`${data}.length`);
      schArr.forEach((sch, i) => {
        if ((0, util_1.alwaysValidSchema)(it, sch))
          return;
        gen.if((0, codegen_1._)`${len} > ${i}`, () => cxt.subschema({
          keyword,
          schemaProp: i,
          dataProp: i
        }, valid));
        cxt.ok(valid);
      });
      function checkStrictTuple(sch) {
        const { opts, errSchemaPath } = it;
        const l = schArr.length;
        const fullTuple = l === sch.minItems && (l === sch.maxItems || sch[extraItems] === false);
        if (opts.strictTuples && !fullTuple) {
          const msg = `"${keyword}" is ${l}-tuple, but minItems or maxItems/${extraItems} are not specified or different at path "${errSchemaPath}"`;
          (0, util_1.checkStrictMode)(it, msg, opts.strictTuples);
        }
      }
    }
    exports.validateTuple = validateTuple;
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/vocabularies/applicator/prefixItems.js
var require_prefixItems = __commonJS({
  "../node_modules/ajv/dist/vocabularies/applicator/prefixItems.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var items_1 = require_items();
    var def = {
      keyword: "prefixItems",
      type: "array",
      schemaType: ["array"],
      before: "uniqueItems",
      code: (cxt) => (0, items_1.validateTuple)(cxt, "items")
    };
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/vocabularies/applicator/items2020.js
var require_items2020 = __commonJS({
  "../node_modules/ajv/dist/vocabularies/applicator/items2020.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var codegen_1 = require_codegen();
    var util_1 = require_util();
    var code_1 = require_code2();
    var additionalItems_1 = require_additionalItems();
    var error = {
      message: ({ params: { len } }) => (0, codegen_1.str)`must NOT have more than ${len} items`,
      params: ({ params: { len } }) => (0, codegen_1._)`{limit: ${len}}`
    };
    var def = {
      keyword: "items",
      type: "array",
      schemaType: ["object", "boolean"],
      before: "uniqueItems",
      error,
      code(cxt) {
        const { schema, parentSchema, it } = cxt;
        const { prefixItems } = parentSchema;
        it.items = true;
        if ((0, util_1.alwaysValidSchema)(it, schema))
          return;
        if (prefixItems)
          (0, additionalItems_1.validateAdditionalItems)(cxt, prefixItems);
        else
          cxt.ok((0, code_1.validateArray)(cxt));
      }
    };
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/vocabularies/applicator/contains.js
var require_contains = __commonJS({
  "../node_modules/ajv/dist/vocabularies/applicator/contains.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var codegen_1 = require_codegen();
    var util_1 = require_util();
    var error = {
      message: ({ params: { min, max } }) => max === void 0 ? (0, codegen_1.str)`must contain at least ${min} valid item(s)` : (0, codegen_1.str)`must contain at least ${min} and no more than ${max} valid item(s)`,
      params: ({ params: { min, max } }) => max === void 0 ? (0, codegen_1._)`{minContains: ${min}}` : (0, codegen_1._)`{minContains: ${min}, maxContains: ${max}}`
    };
    var def = {
      keyword: "contains",
      type: "array",
      schemaType: ["object", "boolean"],
      before: "uniqueItems",
      trackErrors: true,
      error,
      code(cxt) {
        const { gen, schema, parentSchema, data, it } = cxt;
        let min;
        let max;
        const { minContains, maxContains } = parentSchema;
        if (it.opts.next) {
          min = minContains === void 0 ? 1 : minContains;
          max = maxContains;
        } else {
          min = 1;
        }
        const len = gen.const("len", (0, codegen_1._)`${data}.length`);
        cxt.setParams({ min, max });
        if (max === void 0 && min === 0) {
          (0, util_1.checkStrictMode)(it, `"minContains" == 0 without "maxContains": "contains" keyword ignored`);
          return;
        }
        if (max !== void 0 && min > max) {
          (0, util_1.checkStrictMode)(it, `"minContains" > "maxContains" is always invalid`);
          cxt.fail();
          return;
        }
        if ((0, util_1.alwaysValidSchema)(it, schema)) {
          let cond = (0, codegen_1._)`${len} >= ${min}`;
          if (max !== void 0)
            cond = (0, codegen_1._)`${cond} && ${len} <= ${max}`;
          cxt.pass(cond);
          return;
        }
        it.items = true;
        const valid = gen.name("valid");
        if (max === void 0 && min === 1) {
          validateItems(valid, () => gen.if(valid, () => gen.break()));
        } else if (min === 0) {
          gen.let(valid, true);
          if (max !== void 0)
            gen.if((0, codegen_1._)`${data}.length > 0`, validateItemsWithCount);
        } else {
          gen.let(valid, false);
          validateItemsWithCount();
        }
        cxt.result(valid, () => cxt.reset());
        function validateItemsWithCount() {
          const schValid = gen.name("_valid");
          const count = gen.let("count", 0);
          validateItems(schValid, () => gen.if(schValid, () => checkLimits(count)));
        }
        function validateItems(_valid, block) {
          gen.forRange("i", 0, len, (i) => {
            cxt.subschema({
              keyword: "contains",
              dataProp: i,
              dataPropType: util_1.Type.Num,
              compositeRule: true
            }, _valid);
            block();
          });
        }
        function checkLimits(count) {
          gen.code((0, codegen_1._)`${count}++`);
          if (max === void 0) {
            gen.if((0, codegen_1._)`${count} >= ${min}`, () => gen.assign(valid, true).break());
          } else {
            gen.if((0, codegen_1._)`${count} > ${max}`, () => gen.assign(valid, false).break());
            if (min === 1)
              gen.assign(valid, true);
            else
              gen.if((0, codegen_1._)`${count} >= ${min}`, () => gen.assign(valid, true));
          }
        }
      }
    };
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/vocabularies/applicator/dependencies.js
var require_dependencies = __commonJS({
  "../node_modules/ajv/dist/vocabularies/applicator/dependencies.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.validateSchemaDeps = exports.validatePropertyDeps = exports.error = void 0;
    var codegen_1 = require_codegen();
    var util_1 = require_util();
    var code_1 = require_code2();
    exports.error = {
      message: ({ params: { property, depsCount, deps } }) => {
        const property_ies = depsCount === 1 ? "property" : "properties";
        return (0, codegen_1.str)`must have ${property_ies} ${deps} when property ${property} is present`;
      },
      params: ({ params: { property, depsCount, deps, missingProperty } }) => (0, codegen_1._)`{property: ${property},
    missingProperty: ${missingProperty},
    depsCount: ${depsCount},
    deps: ${deps}}`
      // TODO change to reference
    };
    var def = {
      keyword: "dependencies",
      type: "object",
      schemaType: "object",
      error: exports.error,
      code(cxt) {
        const [propDeps, schDeps] = splitDependencies(cxt);
        validatePropertyDeps(cxt, propDeps);
        validateSchemaDeps(cxt, schDeps);
      }
    };
    function splitDependencies({ schema }) {
      const propertyDeps = {};
      const schemaDeps = {};
      for (const key in schema) {
        if (key === "__proto__")
          continue;
        const deps = Array.isArray(schema[key]) ? propertyDeps : schemaDeps;
        deps[key] = schema[key];
      }
      return [propertyDeps, schemaDeps];
    }
    function validatePropertyDeps(cxt, propertyDeps = cxt.schema) {
      const { gen, data, it } = cxt;
      if (Object.keys(propertyDeps).length === 0)
        return;
      const missing = gen.let("missing");
      for (const prop in propertyDeps) {
        const deps = propertyDeps[prop];
        if (deps.length === 0)
          continue;
        const hasProperty = (0, code_1.propertyInData)(gen, data, prop, it.opts.ownProperties);
        cxt.setParams({
          property: prop,
          depsCount: deps.length,
          deps: deps.join(", ")
        });
        if (it.allErrors) {
          gen.if(hasProperty, () => {
            for (const depProp of deps) {
              (0, code_1.checkReportMissingProp)(cxt, depProp);
            }
          });
        } else {
          gen.if((0, codegen_1._)`${hasProperty} && (${(0, code_1.checkMissingProp)(cxt, deps, missing)})`);
          (0, code_1.reportMissingProp)(cxt, missing);
          gen.else();
        }
      }
    }
    exports.validatePropertyDeps = validatePropertyDeps;
    function validateSchemaDeps(cxt, schemaDeps = cxt.schema) {
      const { gen, data, keyword, it } = cxt;
      const valid = gen.name("valid");
      for (const prop in schemaDeps) {
        if ((0, util_1.alwaysValidSchema)(it, schemaDeps[prop]))
          continue;
        gen.if(
          (0, code_1.propertyInData)(gen, data, prop, it.opts.ownProperties),
          () => {
            const schCxt = cxt.subschema({ keyword, schemaProp: prop }, valid);
            cxt.mergeValidEvaluated(schCxt, valid);
          },
          () => gen.var(valid, true)
          // TODO var
        );
        cxt.ok(valid);
      }
    }
    exports.validateSchemaDeps = validateSchemaDeps;
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/vocabularies/applicator/propertyNames.js
var require_propertyNames = __commonJS({
  "../node_modules/ajv/dist/vocabularies/applicator/propertyNames.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var codegen_1 = require_codegen();
    var util_1 = require_util();
    var error = {
      message: "property name must be valid",
      params: ({ params }) => (0, codegen_1._)`{propertyName: ${params.propertyName}}`
    };
    var def = {
      keyword: "propertyNames",
      type: "object",
      schemaType: ["object", "boolean"],
      error,
      code(cxt) {
        const { gen, schema, data, it } = cxt;
        if ((0, util_1.alwaysValidSchema)(it, schema))
          return;
        const valid = gen.name("valid");
        gen.forIn("key", data, (key) => {
          cxt.setParams({ propertyName: key });
          cxt.subschema({
            keyword: "propertyNames",
            data: key,
            dataTypes: ["string"],
            propertyName: key,
            compositeRule: true
          }, valid);
          gen.if((0, codegen_1.not)(valid), () => {
            cxt.error(true);
            if (!it.allErrors)
              gen.break();
          });
        });
        cxt.ok(valid);
      }
    };
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/vocabularies/applicator/additionalProperties.js
var require_additionalProperties = __commonJS({
  "../node_modules/ajv/dist/vocabularies/applicator/additionalProperties.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var code_1 = require_code2();
    var codegen_1 = require_codegen();
    var names_1 = require_names();
    var util_1 = require_util();
    var error = {
      message: "must NOT have additional properties",
      params: ({ params }) => (0, codegen_1._)`{additionalProperty: ${params.additionalProperty}}`
    };
    var def = {
      keyword: "additionalProperties",
      type: ["object"],
      schemaType: ["boolean", "object"],
      allowUndefined: true,
      trackErrors: true,
      error,
      code(cxt) {
        const { gen, schema, parentSchema, data, errsCount, it } = cxt;
        if (!errsCount)
          throw new Error("ajv implementation error");
        const { allErrors, opts } = it;
        it.props = true;
        if (opts.removeAdditional !== "all" && (0, util_1.alwaysValidSchema)(it, schema))
          return;
        const props = (0, code_1.allSchemaProperties)(parentSchema.properties);
        const patProps = (0, code_1.allSchemaProperties)(parentSchema.patternProperties);
        checkAdditionalProperties();
        cxt.ok((0, codegen_1._)`${errsCount} === ${names_1.default.errors}`);
        function checkAdditionalProperties() {
          gen.forIn("key", data, (key) => {
            if (!props.length && !patProps.length)
              additionalPropertyCode(key);
            else
              gen.if(isAdditional(key), () => additionalPropertyCode(key));
          });
        }
        function isAdditional(key) {
          let definedProp;
          if (props.length > 8) {
            const propsSchema = (0, util_1.schemaRefOrVal)(it, parentSchema.properties, "properties");
            definedProp = (0, code_1.isOwnProperty)(gen, propsSchema, key);
          } else if (props.length) {
            definedProp = (0, codegen_1.or)(...props.map((p) => (0, codegen_1._)`${key} === ${p}`));
          } else {
            definedProp = codegen_1.nil;
          }
          if (patProps.length) {
            definedProp = (0, codegen_1.or)(definedProp, ...patProps.map((p) => (0, codegen_1._)`${(0, code_1.usePattern)(cxt, p)}.test(${key})`));
          }
          return (0, codegen_1.not)(definedProp);
        }
        function deleteAdditional(key) {
          gen.code((0, codegen_1._)`delete ${data}[${key}]`);
        }
        function additionalPropertyCode(key) {
          if (opts.removeAdditional === "all" || opts.removeAdditional && schema === false) {
            deleteAdditional(key);
            return;
          }
          if (schema === false) {
            cxt.setParams({ additionalProperty: key });
            cxt.error();
            if (!allErrors)
              gen.break();
            return;
          }
          if (typeof schema == "object" && !(0, util_1.alwaysValidSchema)(it, schema)) {
            const valid = gen.name("valid");
            if (opts.removeAdditional === "failing") {
              applyAdditionalSchema(key, valid, false);
              gen.if((0, codegen_1.not)(valid), () => {
                cxt.reset();
                deleteAdditional(key);
              });
            } else {
              applyAdditionalSchema(key, valid);
              if (!allErrors)
                gen.if((0, codegen_1.not)(valid), () => gen.break());
            }
          }
        }
        function applyAdditionalSchema(key, valid, errors) {
          const subschema = {
            keyword: "additionalProperties",
            dataProp: key,
            dataPropType: util_1.Type.Str
          };
          if (errors === false) {
            Object.assign(subschema, {
              compositeRule: true,
              createErrors: false,
              allErrors: false
            });
          }
          cxt.subschema(subschema, valid);
        }
      }
    };
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/vocabularies/applicator/properties.js
var require_properties = __commonJS({
  "../node_modules/ajv/dist/vocabularies/applicator/properties.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var validate_1 = require_validate();
    var code_1 = require_code2();
    var util_1 = require_util();
    var additionalProperties_1 = require_additionalProperties();
    var def = {
      keyword: "properties",
      type: "object",
      schemaType: "object",
      code(cxt) {
        const { gen, schema, parentSchema, data, it } = cxt;
        if (it.opts.removeAdditional === "all" && parentSchema.additionalProperties === void 0) {
          additionalProperties_1.default.code(new validate_1.KeywordCxt(it, additionalProperties_1.default, "additionalProperties"));
        }
        const allProps = (0, code_1.allSchemaProperties)(schema);
        for (const prop of allProps) {
          it.definedProperties.add(prop);
        }
        if (it.opts.unevaluated && allProps.length && it.props !== true) {
          it.props = util_1.mergeEvaluated.props(gen, (0, util_1.toHash)(allProps), it.props);
        }
        const properties = allProps.filter((p) => !(0, util_1.alwaysValidSchema)(it, schema[p]));
        if (properties.length === 0)
          return;
        const valid = gen.name("valid");
        for (const prop of properties) {
          if (hasDefault(prop)) {
            applyPropertySchema(prop);
          } else {
            gen.if((0, code_1.propertyInData)(gen, data, prop, it.opts.ownProperties));
            applyPropertySchema(prop);
            if (!it.allErrors)
              gen.else().var(valid, true);
            gen.endIf();
          }
          cxt.it.definedProperties.add(prop);
          cxt.ok(valid);
        }
        function hasDefault(prop) {
          return it.opts.useDefaults && !it.compositeRule && schema[prop].default !== void 0;
        }
        function applyPropertySchema(prop) {
          cxt.subschema({
            keyword: "properties",
            schemaProp: prop,
            dataProp: prop
          }, valid);
        }
      }
    };
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/vocabularies/applicator/patternProperties.js
var require_patternProperties = __commonJS({
  "../node_modules/ajv/dist/vocabularies/applicator/patternProperties.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var code_1 = require_code2();
    var codegen_1 = require_codegen();
    var util_1 = require_util();
    var util_2 = require_util();
    var def = {
      keyword: "patternProperties",
      type: "object",
      schemaType: "object",
      code(cxt) {
        const { gen, schema, data, parentSchema, it } = cxt;
        const { opts } = it;
        const patterns = (0, code_1.allSchemaProperties)(schema);
        const alwaysValidPatterns = patterns.filter((p) => (0, util_1.alwaysValidSchema)(it, schema[p]));
        if (patterns.length === 0 || alwaysValidPatterns.length === patterns.length && (!it.opts.unevaluated || it.props === true)) {
          return;
        }
        const checkProperties = opts.strictSchema && !opts.allowMatchingProperties && parentSchema.properties;
        const valid = gen.name("valid");
        if (it.props !== true && !(it.props instanceof codegen_1.Name)) {
          it.props = (0, util_2.evaluatedPropsToName)(gen, it.props);
        }
        const { props } = it;
        validatePatternProperties();
        function validatePatternProperties() {
          for (const pat of patterns) {
            if (checkProperties)
              checkMatchingProperties(pat);
            if (it.allErrors) {
              validateProperties(pat);
            } else {
              gen.var(valid, true);
              validateProperties(pat);
              gen.if(valid);
            }
          }
        }
        function checkMatchingProperties(pat) {
          for (const prop in checkProperties) {
            if (new RegExp(pat).test(prop)) {
              (0, util_1.checkStrictMode)(it, `property ${prop} matches pattern ${pat} (use allowMatchingProperties)`);
            }
          }
        }
        function validateProperties(pat) {
          gen.forIn("key", data, (key) => {
            gen.if((0, codegen_1._)`${(0, code_1.usePattern)(cxt, pat)}.test(${key})`, () => {
              const alwaysValid = alwaysValidPatterns.includes(pat);
              if (!alwaysValid) {
                cxt.subschema({
                  keyword: "patternProperties",
                  schemaProp: pat,
                  dataProp: key,
                  dataPropType: util_2.Type.Str
                }, valid);
              }
              if (it.opts.unevaluated && props !== true) {
                gen.assign((0, codegen_1._)`${props}[${key}]`, true);
              } else if (!alwaysValid && !it.allErrors) {
                gen.if((0, codegen_1.not)(valid), () => gen.break());
              }
            });
          });
        }
      }
    };
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/vocabularies/applicator/not.js
var require_not = __commonJS({
  "../node_modules/ajv/dist/vocabularies/applicator/not.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var util_1 = require_util();
    var def = {
      keyword: "not",
      schemaType: ["object", "boolean"],
      trackErrors: true,
      code(cxt) {
        const { gen, schema, it } = cxt;
        if ((0, util_1.alwaysValidSchema)(it, schema)) {
          cxt.fail();
          return;
        }
        const valid = gen.name("valid");
        cxt.subschema({
          keyword: "not",
          compositeRule: true,
          createErrors: false,
          allErrors: false
        }, valid);
        cxt.failResult(valid, () => cxt.reset(), () => cxt.error());
      },
      error: { message: "must NOT be valid" }
    };
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/vocabularies/applicator/anyOf.js
var require_anyOf = __commonJS({
  "../node_modules/ajv/dist/vocabularies/applicator/anyOf.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var code_1 = require_code2();
    var def = {
      keyword: "anyOf",
      schemaType: "array",
      trackErrors: true,
      code: code_1.validateUnion,
      error: { message: "must match a schema in anyOf" }
    };
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/vocabularies/applicator/oneOf.js
var require_oneOf = __commonJS({
  "../node_modules/ajv/dist/vocabularies/applicator/oneOf.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var codegen_1 = require_codegen();
    var util_1 = require_util();
    var error = {
      message: "must match exactly one schema in oneOf",
      params: ({ params }) => (0, codegen_1._)`{passingSchemas: ${params.passing}}`
    };
    var def = {
      keyword: "oneOf",
      schemaType: "array",
      trackErrors: true,
      error,
      code(cxt) {
        const { gen, schema, parentSchema, it } = cxt;
        if (!Array.isArray(schema))
          throw new Error("ajv implementation error");
        if (it.opts.discriminator && parentSchema.discriminator)
          return;
        const schArr = schema;
        const valid = gen.let("valid", false);
        const passing = gen.let("passing", null);
        const schValid = gen.name("_valid");
        cxt.setParams({ passing });
        gen.block(validateOneOf);
        cxt.result(valid, () => cxt.reset(), () => cxt.error(true));
        function validateOneOf() {
          schArr.forEach((sch, i) => {
            let schCxt;
            if ((0, util_1.alwaysValidSchema)(it, sch)) {
              gen.var(schValid, true);
            } else {
              schCxt = cxt.subschema({
                keyword: "oneOf",
                schemaProp: i,
                compositeRule: true
              }, schValid);
            }
            if (i > 0) {
              gen.if((0, codegen_1._)`${schValid} && ${valid}`).assign(valid, false).assign(passing, (0, codegen_1._)`[${passing}, ${i}]`).else();
            }
            gen.if(schValid, () => {
              gen.assign(valid, true);
              gen.assign(passing, i);
              if (schCxt)
                cxt.mergeEvaluated(schCxt, codegen_1.Name);
            });
          });
        }
      }
    };
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/vocabularies/applicator/allOf.js
var require_allOf = __commonJS({
  "../node_modules/ajv/dist/vocabularies/applicator/allOf.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var util_1 = require_util();
    var def = {
      keyword: "allOf",
      schemaType: "array",
      code(cxt) {
        const { gen, schema, it } = cxt;
        if (!Array.isArray(schema))
          throw new Error("ajv implementation error");
        const valid = gen.name("valid");
        schema.forEach((sch, i) => {
          if ((0, util_1.alwaysValidSchema)(it, sch))
            return;
          const schCxt = cxt.subschema({ keyword: "allOf", schemaProp: i }, valid);
          cxt.ok(valid);
          cxt.mergeEvaluated(schCxt);
        });
      }
    };
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/vocabularies/applicator/if.js
var require_if = __commonJS({
  "../node_modules/ajv/dist/vocabularies/applicator/if.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var codegen_1 = require_codegen();
    var util_1 = require_util();
    var error = {
      message: ({ params }) => (0, codegen_1.str)`must match "${params.ifClause}" schema`,
      params: ({ params }) => (0, codegen_1._)`{failingKeyword: ${params.ifClause}}`
    };
    var def = {
      keyword: "if",
      schemaType: ["object", "boolean"],
      trackErrors: true,
      error,
      code(cxt) {
        const { gen, parentSchema, it } = cxt;
        if (parentSchema.then === void 0 && parentSchema.else === void 0) {
          (0, util_1.checkStrictMode)(it, '"if" without "then" and "else" is ignored');
        }
        const hasThen = hasSchema(it, "then");
        const hasElse = hasSchema(it, "else");
        if (!hasThen && !hasElse)
          return;
        const valid = gen.let("valid", true);
        const schValid = gen.name("_valid");
        validateIf();
        cxt.reset();
        if (hasThen && hasElse) {
          const ifClause = gen.let("ifClause");
          cxt.setParams({ ifClause });
          gen.if(schValid, validateClause("then", ifClause), validateClause("else", ifClause));
        } else if (hasThen) {
          gen.if(schValid, validateClause("then"));
        } else {
          gen.if((0, codegen_1.not)(schValid), validateClause("else"));
        }
        cxt.pass(valid, () => cxt.error(true));
        function validateIf() {
          const schCxt = cxt.subschema({
            keyword: "if",
            compositeRule: true,
            createErrors: false,
            allErrors: false
          }, schValid);
          cxt.mergeEvaluated(schCxt);
        }
        function validateClause(keyword, ifClause) {
          return () => {
            const schCxt = cxt.subschema({ keyword }, schValid);
            gen.assign(valid, schValid);
            cxt.mergeValidEvaluated(schCxt, valid);
            if (ifClause)
              gen.assign(ifClause, (0, codegen_1._)`${keyword}`);
            else
              cxt.setParams({ ifClause: keyword });
          };
        }
      }
    };
    function hasSchema(it, keyword) {
      const schema = it.schema[keyword];
      return schema !== void 0 && !(0, util_1.alwaysValidSchema)(it, schema);
    }
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/vocabularies/applicator/thenElse.js
var require_thenElse = __commonJS({
  "../node_modules/ajv/dist/vocabularies/applicator/thenElse.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var util_1 = require_util();
    var def = {
      keyword: ["then", "else"],
      schemaType: ["object", "boolean"],
      code({ keyword, parentSchema, it }) {
        if (parentSchema.if === void 0)
          (0, util_1.checkStrictMode)(it, `"${keyword}" without "if" is ignored`);
      }
    };
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/vocabularies/applicator/index.js
var require_applicator = __commonJS({
  "../node_modules/ajv/dist/vocabularies/applicator/index.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var additionalItems_1 = require_additionalItems();
    var prefixItems_1 = require_prefixItems();
    var items_1 = require_items();
    var items2020_1 = require_items2020();
    var contains_1 = require_contains();
    var dependencies_1 = require_dependencies();
    var propertyNames_1 = require_propertyNames();
    var additionalProperties_1 = require_additionalProperties();
    var properties_1 = require_properties();
    var patternProperties_1 = require_patternProperties();
    var not_1 = require_not();
    var anyOf_1 = require_anyOf();
    var oneOf_1 = require_oneOf();
    var allOf_1 = require_allOf();
    var if_1 = require_if();
    var thenElse_1 = require_thenElse();
    function getApplicator(draft2020 = false) {
      const applicator = [
        // any
        not_1.default,
        anyOf_1.default,
        oneOf_1.default,
        allOf_1.default,
        if_1.default,
        thenElse_1.default,
        // object
        propertyNames_1.default,
        additionalProperties_1.default,
        dependencies_1.default,
        properties_1.default,
        patternProperties_1.default
      ];
      if (draft2020)
        applicator.push(prefixItems_1.default, items2020_1.default);
      else
        applicator.push(additionalItems_1.default, items_1.default);
      applicator.push(contains_1.default);
      return applicator;
    }
    exports.default = getApplicator;
  }
});

// ../node_modules/ajv/dist/vocabularies/dynamic/dynamicAnchor.js
var require_dynamicAnchor = __commonJS({
  "../node_modules/ajv/dist/vocabularies/dynamic/dynamicAnchor.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.dynamicAnchor = void 0;
    var codegen_1 = require_codegen();
    var names_1 = require_names();
    var compile_1 = require_compile();
    var ref_1 = require_ref();
    var def = {
      keyword: "$dynamicAnchor",
      schemaType: "string",
      code: (cxt) => dynamicAnchor(cxt, cxt.schema)
    };
    function dynamicAnchor(cxt, anchor) {
      const { gen, it } = cxt;
      it.schemaEnv.root.dynamicAnchors[anchor] = true;
      const v = (0, codegen_1._)`${names_1.default.dynamicAnchors}${(0, codegen_1.getProperty)(anchor)}`;
      const validate2 = it.errSchemaPath === "#" ? it.validateName : _getValidate(cxt);
      gen.if((0, codegen_1._)`!${v}`, () => gen.assign(v, validate2));
    }
    exports.dynamicAnchor = dynamicAnchor;
    function _getValidate(cxt) {
      const { schemaEnv, schema, self } = cxt.it;
      const { root, baseId, localRefs, meta } = schemaEnv.root;
      const { schemaId } = self.opts;
      const sch = new compile_1.SchemaEnv({ schema, schemaId, root, baseId, localRefs, meta });
      compile_1.compileSchema.call(self, sch);
      return (0, ref_1.getValidate)(cxt, sch);
    }
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/vocabularies/dynamic/dynamicRef.js
var require_dynamicRef = __commonJS({
  "../node_modules/ajv/dist/vocabularies/dynamic/dynamicRef.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.dynamicRef = void 0;
    var codegen_1 = require_codegen();
    var names_1 = require_names();
    var ref_1 = require_ref();
    var def = {
      keyword: "$dynamicRef",
      schemaType: "string",
      code: (cxt) => dynamicRef(cxt, cxt.schema)
    };
    function dynamicRef(cxt, ref) {
      const { gen, keyword, it } = cxt;
      if (ref[0] !== "#")
        throw new Error(`"${keyword}" only supports hash fragment reference`);
      const anchor = ref.slice(1);
      if (it.allErrors) {
        _dynamicRef();
      } else {
        const valid = gen.let("valid", false);
        _dynamicRef(valid);
        cxt.ok(valid);
      }
      function _dynamicRef(valid) {
        if (it.schemaEnv.root.dynamicAnchors[anchor]) {
          const v = gen.let("_v", (0, codegen_1._)`${names_1.default.dynamicAnchors}${(0, codegen_1.getProperty)(anchor)}`);
          gen.if(v, _callRef(v, valid), _callRef(it.validateName, valid));
        } else {
          _callRef(it.validateName, valid)();
        }
      }
      function _callRef(validate2, valid) {
        return valid ? () => gen.block(() => {
          (0, ref_1.callRef)(cxt, validate2);
          gen.let(valid, true);
        }) : () => (0, ref_1.callRef)(cxt, validate2);
      }
    }
    exports.dynamicRef = dynamicRef;
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/vocabularies/dynamic/recursiveAnchor.js
var require_recursiveAnchor = __commonJS({
  "../node_modules/ajv/dist/vocabularies/dynamic/recursiveAnchor.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var dynamicAnchor_1 = require_dynamicAnchor();
    var util_1 = require_util();
    var def = {
      keyword: "$recursiveAnchor",
      schemaType: "boolean",
      code(cxt) {
        if (cxt.schema)
          (0, dynamicAnchor_1.dynamicAnchor)(cxt, "");
        else
          (0, util_1.checkStrictMode)(cxt.it, "$recursiveAnchor: false is ignored");
      }
    };
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/vocabularies/dynamic/recursiveRef.js
var require_recursiveRef = __commonJS({
  "../node_modules/ajv/dist/vocabularies/dynamic/recursiveRef.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var dynamicRef_1 = require_dynamicRef();
    var def = {
      keyword: "$recursiveRef",
      schemaType: "string",
      code: (cxt) => (0, dynamicRef_1.dynamicRef)(cxt, cxt.schema)
    };
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/vocabularies/dynamic/index.js
var require_dynamic = __commonJS({
  "../node_modules/ajv/dist/vocabularies/dynamic/index.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var dynamicAnchor_1 = require_dynamicAnchor();
    var dynamicRef_1 = require_dynamicRef();
    var recursiveAnchor_1 = require_recursiveAnchor();
    var recursiveRef_1 = require_recursiveRef();
    var dynamic = [dynamicAnchor_1.default, dynamicRef_1.default, recursiveAnchor_1.default, recursiveRef_1.default];
    exports.default = dynamic;
  }
});

// ../node_modules/ajv/dist/vocabularies/validation/dependentRequired.js
var require_dependentRequired = __commonJS({
  "../node_modules/ajv/dist/vocabularies/validation/dependentRequired.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var dependencies_1 = require_dependencies();
    var def = {
      keyword: "dependentRequired",
      type: "object",
      schemaType: "object",
      error: dependencies_1.error,
      code: (cxt) => (0, dependencies_1.validatePropertyDeps)(cxt)
    };
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/vocabularies/applicator/dependentSchemas.js
var require_dependentSchemas = __commonJS({
  "../node_modules/ajv/dist/vocabularies/applicator/dependentSchemas.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var dependencies_1 = require_dependencies();
    var def = {
      keyword: "dependentSchemas",
      type: "object",
      schemaType: "object",
      code: (cxt) => (0, dependencies_1.validateSchemaDeps)(cxt)
    };
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/vocabularies/validation/limitContains.js
var require_limitContains = __commonJS({
  "../node_modules/ajv/dist/vocabularies/validation/limitContains.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var util_1 = require_util();
    var def = {
      keyword: ["maxContains", "minContains"],
      type: "array",
      schemaType: "number",
      code({ keyword, parentSchema, it }) {
        if (parentSchema.contains === void 0) {
          (0, util_1.checkStrictMode)(it, `"${keyword}" without "contains" is ignored`);
        }
      }
    };
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/vocabularies/next.js
var require_next = __commonJS({
  "../node_modules/ajv/dist/vocabularies/next.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var dependentRequired_1 = require_dependentRequired();
    var dependentSchemas_1 = require_dependentSchemas();
    var limitContains_1 = require_limitContains();
    var next = [dependentRequired_1.default, dependentSchemas_1.default, limitContains_1.default];
    exports.default = next;
  }
});

// ../node_modules/ajv/dist/vocabularies/unevaluated/unevaluatedProperties.js
var require_unevaluatedProperties = __commonJS({
  "../node_modules/ajv/dist/vocabularies/unevaluated/unevaluatedProperties.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var codegen_1 = require_codegen();
    var util_1 = require_util();
    var names_1 = require_names();
    var error = {
      message: "must NOT have unevaluated properties",
      params: ({ params }) => (0, codegen_1._)`{unevaluatedProperty: ${params.unevaluatedProperty}}`
    };
    var def = {
      keyword: "unevaluatedProperties",
      type: "object",
      schemaType: ["boolean", "object"],
      trackErrors: true,
      error,
      code(cxt) {
        const { gen, schema, data, errsCount, it } = cxt;
        if (!errsCount)
          throw new Error("ajv implementation error");
        const { allErrors, props } = it;
        if (props instanceof codegen_1.Name) {
          gen.if((0, codegen_1._)`${props} !== true`, () => gen.forIn("key", data, (key) => gen.if(unevaluatedDynamic(props, key), () => unevaluatedPropCode(key))));
        } else if (props !== true) {
          gen.forIn("key", data, (key) => props === void 0 ? unevaluatedPropCode(key) : gen.if(unevaluatedStatic(props, key), () => unevaluatedPropCode(key)));
        }
        it.props = true;
        cxt.ok((0, codegen_1._)`${errsCount} === ${names_1.default.errors}`);
        function unevaluatedPropCode(key) {
          if (schema === false) {
            cxt.setParams({ unevaluatedProperty: key });
            cxt.error();
            if (!allErrors)
              gen.break();
            return;
          }
          if (!(0, util_1.alwaysValidSchema)(it, schema)) {
            const valid = gen.name("valid");
            cxt.subschema({
              keyword: "unevaluatedProperties",
              dataProp: key,
              dataPropType: util_1.Type.Str
            }, valid);
            if (!allErrors)
              gen.if((0, codegen_1.not)(valid), () => gen.break());
          }
        }
        function unevaluatedDynamic(evaluatedProps, key) {
          return (0, codegen_1._)`!${evaluatedProps} || !${evaluatedProps}[${key}]`;
        }
        function unevaluatedStatic(evaluatedProps, key) {
          const ps = [];
          for (const p in evaluatedProps) {
            if (evaluatedProps[p] === true)
              ps.push((0, codegen_1._)`${key} !== ${p}`);
          }
          return (0, codegen_1.and)(...ps);
        }
      }
    };
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/vocabularies/unevaluated/unevaluatedItems.js
var require_unevaluatedItems = __commonJS({
  "../node_modules/ajv/dist/vocabularies/unevaluated/unevaluatedItems.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var codegen_1 = require_codegen();
    var util_1 = require_util();
    var error = {
      message: ({ params: { len } }) => (0, codegen_1.str)`must NOT have more than ${len} items`,
      params: ({ params: { len } }) => (0, codegen_1._)`{limit: ${len}}`
    };
    var def = {
      keyword: "unevaluatedItems",
      type: "array",
      schemaType: ["boolean", "object"],
      error,
      code(cxt) {
        const { gen, schema, data, it } = cxt;
        const items = it.items || 0;
        if (items === true)
          return;
        const len = gen.const("len", (0, codegen_1._)`${data}.length`);
        if (schema === false) {
          cxt.setParams({ len: items });
          cxt.fail((0, codegen_1._)`${len} > ${items}`);
        } else if (typeof schema == "object" && !(0, util_1.alwaysValidSchema)(it, schema)) {
          const valid = gen.var("valid", (0, codegen_1._)`${len} <= ${items}`);
          gen.if((0, codegen_1.not)(valid), () => validateItems(valid, items));
          cxt.ok(valid);
        }
        it.items = true;
        function validateItems(valid, from) {
          gen.forRange("i", from, len, (i) => {
            cxt.subschema({ keyword: "unevaluatedItems", dataProp: i, dataPropType: util_1.Type.Num }, valid);
            if (!it.allErrors)
              gen.if((0, codegen_1.not)(valid), () => gen.break());
          });
        }
      }
    };
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/vocabularies/unevaluated/index.js
var require_unevaluated = __commonJS({
  "../node_modules/ajv/dist/vocabularies/unevaluated/index.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var unevaluatedProperties_1 = require_unevaluatedProperties();
    var unevaluatedItems_1 = require_unevaluatedItems();
    var unevaluated = [unevaluatedProperties_1.default, unevaluatedItems_1.default];
    exports.default = unevaluated;
  }
});

// ../node_modules/ajv/dist/vocabularies/format/format.js
var require_format = __commonJS({
  "../node_modules/ajv/dist/vocabularies/format/format.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var codegen_1 = require_codegen();
    var error = {
      message: ({ schemaCode }) => (0, codegen_1.str)`must match format "${schemaCode}"`,
      params: ({ schemaCode }) => (0, codegen_1._)`{format: ${schemaCode}}`
    };
    var def = {
      keyword: "format",
      type: ["number", "string"],
      schemaType: "string",
      $data: true,
      error,
      code(cxt, ruleType) {
        const { gen, data, $data, schema, schemaCode, it } = cxt;
        const { opts, errSchemaPath, schemaEnv, self } = it;
        if (!opts.validateFormats)
          return;
        if ($data)
          validate$DataFormat();
        else
          validateFormat();
        function validate$DataFormat() {
          const fmts = gen.scopeValue("formats", {
            ref: self.formats,
            code: opts.code.formats
          });
          const fDef = gen.const("fDef", (0, codegen_1._)`${fmts}[${schemaCode}]`);
          const fType = gen.let("fType");
          const format2 = gen.let("format");
          gen.if((0, codegen_1._)`typeof ${fDef} == "object" && !(${fDef} instanceof RegExp)`, () => gen.assign(fType, (0, codegen_1._)`${fDef}.type || "string"`).assign(format2, (0, codegen_1._)`${fDef}.validate`), () => gen.assign(fType, (0, codegen_1._)`"string"`).assign(format2, fDef));
          cxt.fail$data((0, codegen_1.or)(unknownFmt(), invalidFmt()));
          function unknownFmt() {
            if (opts.strictSchema === false)
              return codegen_1.nil;
            return (0, codegen_1._)`${schemaCode} && !${format2}`;
          }
          function invalidFmt() {
            const callFormat = schemaEnv.$async ? (0, codegen_1._)`(${fDef}.async ? await ${format2}(${data}) : ${format2}(${data}))` : (0, codegen_1._)`${format2}(${data})`;
            const validData = (0, codegen_1._)`(typeof ${format2} == "function" ? ${callFormat} : ${format2}.test(${data}))`;
            return (0, codegen_1._)`${format2} && ${format2} !== true && ${fType} === ${ruleType} && !${validData}`;
          }
        }
        function validateFormat() {
          const formatDef = self.formats[schema];
          if (!formatDef) {
            unknownFormat();
            return;
          }
          if (formatDef === true)
            return;
          const [fmtType, format2, fmtRef] = getFormat(formatDef);
          if (fmtType === ruleType)
            cxt.pass(validCondition());
          function unknownFormat() {
            if (opts.strictSchema === false) {
              self.logger.warn(unknownMsg());
              return;
            }
            throw new Error(unknownMsg());
            function unknownMsg() {
              return `unknown format "${schema}" ignored in schema at path "${errSchemaPath}"`;
            }
          }
          function getFormat(fmtDef) {
            const code = fmtDef instanceof RegExp ? (0, codegen_1.regexpCode)(fmtDef) : opts.code.formats ? (0, codegen_1._)`${opts.code.formats}${(0, codegen_1.getProperty)(schema)}` : void 0;
            const fmt = gen.scopeValue("formats", { key: schema, ref: fmtDef, code });
            if (typeof fmtDef == "object" && !(fmtDef instanceof RegExp)) {
              return [fmtDef.type || "string", fmtDef.validate, (0, codegen_1._)`${fmt}.validate`];
            }
            return ["string", fmtDef, fmt];
          }
          function validCondition() {
            if (typeof formatDef == "object" && !(formatDef instanceof RegExp) && formatDef.async) {
              if (!schemaEnv.$async)
                throw new Error("async format in sync schema");
              return (0, codegen_1._)`await ${fmtRef}(${data})`;
            }
            return typeof format2 == "function" ? (0, codegen_1._)`${fmtRef}(${data})` : (0, codegen_1._)`${fmtRef}.test(${data})`;
          }
        }
      }
    };
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/vocabularies/format/index.js
var require_format2 = __commonJS({
  "../node_modules/ajv/dist/vocabularies/format/index.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var format_1 = require_format();
    var format2 = [format_1.default];
    exports.default = format2;
  }
});

// ../node_modules/ajv/dist/vocabularies/metadata.js
var require_metadata = __commonJS({
  "../node_modules/ajv/dist/vocabularies/metadata.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.contentVocabulary = exports.metadataVocabulary = void 0;
    exports.metadataVocabulary = [
      "title",
      "description",
      "default",
      "deprecated",
      "readOnly",
      "writeOnly",
      "examples"
    ];
    exports.contentVocabulary = [
      "contentMediaType",
      "contentEncoding",
      "contentSchema"
    ];
  }
});

// ../node_modules/ajv/dist/vocabularies/draft2020.js
var require_draft2020 = __commonJS({
  "../node_modules/ajv/dist/vocabularies/draft2020.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var core_1 = require_core2();
    var validation_1 = require_validation();
    var applicator_1 = require_applicator();
    var dynamic_1 = require_dynamic();
    var next_1 = require_next();
    var unevaluated_1 = require_unevaluated();
    var format_1 = require_format2();
    var metadata_1 = require_metadata();
    var draft2020Vocabularies = [
      dynamic_1.default,
      core_1.default,
      validation_1.default,
      (0, applicator_1.default)(true),
      format_1.default,
      metadata_1.metadataVocabulary,
      metadata_1.contentVocabulary,
      next_1.default,
      unevaluated_1.default
    ];
    exports.default = draft2020Vocabularies;
  }
});

// ../node_modules/ajv/dist/vocabularies/discriminator/types.js
var require_types = __commonJS({
  "../node_modules/ajv/dist/vocabularies/discriminator/types.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.DiscrError = void 0;
    var DiscrError;
    (function(DiscrError2) {
      DiscrError2["Tag"] = "tag";
      DiscrError2["Mapping"] = "mapping";
    })(DiscrError || (exports.DiscrError = DiscrError = {}));
  }
});

// ../node_modules/ajv/dist/vocabularies/discriminator/index.js
var require_discriminator = __commonJS({
  "../node_modules/ajv/dist/vocabularies/discriminator/index.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var codegen_1 = require_codegen();
    var types_1 = require_types();
    var compile_1 = require_compile();
    var ref_error_1 = require_ref_error();
    var util_1 = require_util();
    var error = {
      message: ({ params: { discrError, tagName } }) => discrError === types_1.DiscrError.Tag ? `tag "${tagName}" must be string` : `value of tag "${tagName}" must be in oneOf`,
      params: ({ params: { discrError, tag, tagName } }) => (0, codegen_1._)`{error: ${discrError}, tag: ${tagName}, tagValue: ${tag}}`
    };
    var def = {
      keyword: "discriminator",
      type: "object",
      schemaType: "object",
      error,
      code(cxt) {
        const { gen, data, schema, parentSchema, it } = cxt;
        const { oneOf } = parentSchema;
        if (!it.opts.discriminator) {
          throw new Error("discriminator: requires discriminator option");
        }
        const tagName = schema.propertyName;
        if (typeof tagName != "string")
          throw new Error("discriminator: requires propertyName");
        if (schema.mapping)
          throw new Error("discriminator: mapping is not supported");
        if (!oneOf)
          throw new Error("discriminator: requires oneOf keyword");
        const valid = gen.let("valid", false);
        const tag = gen.const("tag", (0, codegen_1._)`${data}${(0, codegen_1.getProperty)(tagName)}`);
        gen.if((0, codegen_1._)`typeof ${tag} == "string"`, () => validateMapping(), () => cxt.error(false, { discrError: types_1.DiscrError.Tag, tag, tagName }));
        cxt.ok(valid);
        function validateMapping() {
          const mapping = getMapping();
          gen.if(false);
          for (const tagValue in mapping) {
            gen.elseIf((0, codegen_1._)`${tag} === ${tagValue}`);
            gen.assign(valid, applyTagSchema(mapping[tagValue]));
          }
          gen.else();
          cxt.error(false, { discrError: types_1.DiscrError.Mapping, tag, tagName });
          gen.endIf();
        }
        function applyTagSchema(schemaProp) {
          const _valid = gen.name("valid");
          const schCxt = cxt.subschema({ keyword: "oneOf", schemaProp }, _valid);
          cxt.mergeEvaluated(schCxt, codegen_1.Name);
          return _valid;
        }
        function getMapping() {
          var _a;
          const oneOfMapping = {};
          const topRequired = hasRequired(parentSchema);
          let tagRequired = true;
          for (let i = 0; i < oneOf.length; i++) {
            let sch = oneOf[i];
            if ((sch === null || sch === void 0 ? void 0 : sch.$ref) && !(0, util_1.schemaHasRulesButRef)(sch, it.self.RULES)) {
              const ref = sch.$ref;
              sch = compile_1.resolveRef.call(it.self, it.schemaEnv.root, it.baseId, ref);
              if (sch instanceof compile_1.SchemaEnv)
                sch = sch.schema;
              if (sch === void 0)
                throw new ref_error_1.default(it.opts.uriResolver, it.baseId, ref);
            }
            const propSch = (_a = sch === null || sch === void 0 ? void 0 : sch.properties) === null || _a === void 0 ? void 0 : _a[tagName];
            if (typeof propSch != "object") {
              throw new Error(`discriminator: oneOf subschemas (or referenced schemas) must have "properties/${tagName}"`);
            }
            tagRequired = tagRequired && (topRequired || hasRequired(sch));
            addMappings(propSch, i);
          }
          if (!tagRequired)
            throw new Error(`discriminator: "${tagName}" must be required`);
          return oneOfMapping;
          function hasRequired({ required }) {
            return Array.isArray(required) && required.includes(tagName);
          }
          function addMappings(sch, i) {
            if (sch.const) {
              addMapping(sch.const, i);
            } else if (sch.enum) {
              for (const tagValue of sch.enum) {
                addMapping(tagValue, i);
              }
            } else {
              throw new Error(`discriminator: "properties/${tagName}" must have "const" or "enum"`);
            }
          }
          function addMapping(tagValue, i) {
            if (typeof tagValue != "string" || tagValue in oneOfMapping) {
              throw new Error(`discriminator: "${tagName}" values must be unique strings`);
            }
            oneOfMapping[tagValue] = i;
          }
        }
      }
    };
    exports.default = def;
  }
});

// ../node_modules/ajv/dist/refs/json-schema-2020-12/schema.json
var require_schema = __commonJS({
  "../node_modules/ajv/dist/refs/json-schema-2020-12/schema.json"(exports, module) {
    module.exports = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://json-schema.org/draft/2020-12/schema",
      $vocabulary: {
        "https://json-schema.org/draft/2020-12/vocab/core": true,
        "https://json-schema.org/draft/2020-12/vocab/applicator": true,
        "https://json-schema.org/draft/2020-12/vocab/unevaluated": true,
        "https://json-schema.org/draft/2020-12/vocab/validation": true,
        "https://json-schema.org/draft/2020-12/vocab/meta-data": true,
        "https://json-schema.org/draft/2020-12/vocab/format-annotation": true,
        "https://json-schema.org/draft/2020-12/vocab/content": true
      },
      $dynamicAnchor: "meta",
      title: "Core and Validation specifications meta-schema",
      allOf: [
        { $ref: "meta/core" },
        { $ref: "meta/applicator" },
        { $ref: "meta/unevaluated" },
        { $ref: "meta/validation" },
        { $ref: "meta/meta-data" },
        { $ref: "meta/format-annotation" },
        { $ref: "meta/content" }
      ],
      type: ["object", "boolean"],
      $comment: "This meta-schema also defines keywords that have appeared in previous drafts in order to prevent incompatible extensions as they remain in common use.",
      properties: {
        definitions: {
          $comment: '"definitions" has been replaced by "$defs".',
          type: "object",
          additionalProperties: { $dynamicRef: "#meta" },
          deprecated: true,
          default: {}
        },
        dependencies: {
          $comment: '"dependencies" has been split and replaced by "dependentSchemas" and "dependentRequired" in order to serve their differing semantics.',
          type: "object",
          additionalProperties: {
            anyOf: [{ $dynamicRef: "#meta" }, { $ref: "meta/validation#/$defs/stringArray" }]
          },
          deprecated: true,
          default: {}
        },
        $recursiveAnchor: {
          $comment: '"$recursiveAnchor" has been replaced by "$dynamicAnchor".',
          $ref: "meta/core#/$defs/anchorString",
          deprecated: true
        },
        $recursiveRef: {
          $comment: '"$recursiveRef" has been replaced by "$dynamicRef".',
          $ref: "meta/core#/$defs/uriReferenceString",
          deprecated: true
        }
      }
    };
  }
});

// ../node_modules/ajv/dist/refs/json-schema-2020-12/meta/applicator.json
var require_applicator2 = __commonJS({
  "../node_modules/ajv/dist/refs/json-schema-2020-12/meta/applicator.json"(exports, module) {
    module.exports = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://json-schema.org/draft/2020-12/meta/applicator",
      $vocabulary: {
        "https://json-schema.org/draft/2020-12/vocab/applicator": true
      },
      $dynamicAnchor: "meta",
      title: "Applicator vocabulary meta-schema",
      type: ["object", "boolean"],
      properties: {
        prefixItems: { $ref: "#/$defs/schemaArray" },
        items: { $dynamicRef: "#meta" },
        contains: { $dynamicRef: "#meta" },
        additionalProperties: { $dynamicRef: "#meta" },
        properties: {
          type: "object",
          additionalProperties: { $dynamicRef: "#meta" },
          default: {}
        },
        patternProperties: {
          type: "object",
          additionalProperties: { $dynamicRef: "#meta" },
          propertyNames: { format: "regex" },
          default: {}
        },
        dependentSchemas: {
          type: "object",
          additionalProperties: { $dynamicRef: "#meta" },
          default: {}
        },
        propertyNames: { $dynamicRef: "#meta" },
        if: { $dynamicRef: "#meta" },
        then: { $dynamicRef: "#meta" },
        else: { $dynamicRef: "#meta" },
        allOf: { $ref: "#/$defs/schemaArray" },
        anyOf: { $ref: "#/$defs/schemaArray" },
        oneOf: { $ref: "#/$defs/schemaArray" },
        not: { $dynamicRef: "#meta" }
      },
      $defs: {
        schemaArray: {
          type: "array",
          minItems: 1,
          items: { $dynamicRef: "#meta" }
        }
      }
    };
  }
});

// ../node_modules/ajv/dist/refs/json-schema-2020-12/meta/unevaluated.json
var require_unevaluated2 = __commonJS({
  "../node_modules/ajv/dist/refs/json-schema-2020-12/meta/unevaluated.json"(exports, module) {
    module.exports = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://json-schema.org/draft/2020-12/meta/unevaluated",
      $vocabulary: {
        "https://json-schema.org/draft/2020-12/vocab/unevaluated": true
      },
      $dynamicAnchor: "meta",
      title: "Unevaluated applicator vocabulary meta-schema",
      type: ["object", "boolean"],
      properties: {
        unevaluatedItems: { $dynamicRef: "#meta" },
        unevaluatedProperties: { $dynamicRef: "#meta" }
      }
    };
  }
});

// ../node_modules/ajv/dist/refs/json-schema-2020-12/meta/content.json
var require_content = __commonJS({
  "../node_modules/ajv/dist/refs/json-schema-2020-12/meta/content.json"(exports, module) {
    module.exports = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://json-schema.org/draft/2020-12/meta/content",
      $vocabulary: {
        "https://json-schema.org/draft/2020-12/vocab/content": true
      },
      $dynamicAnchor: "meta",
      title: "Content vocabulary meta-schema",
      type: ["object", "boolean"],
      properties: {
        contentEncoding: { type: "string" },
        contentMediaType: { type: "string" },
        contentSchema: { $dynamicRef: "#meta" }
      }
    };
  }
});

// ../node_modules/ajv/dist/refs/json-schema-2020-12/meta/core.json
var require_core3 = __commonJS({
  "../node_modules/ajv/dist/refs/json-schema-2020-12/meta/core.json"(exports, module) {
    module.exports = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://json-schema.org/draft/2020-12/meta/core",
      $vocabulary: {
        "https://json-schema.org/draft/2020-12/vocab/core": true
      },
      $dynamicAnchor: "meta",
      title: "Core vocabulary meta-schema",
      type: ["object", "boolean"],
      properties: {
        $id: {
          $ref: "#/$defs/uriReferenceString",
          $comment: "Non-empty fragments not allowed.",
          pattern: "^[^#]*#?$"
        },
        $schema: { $ref: "#/$defs/uriString" },
        $ref: { $ref: "#/$defs/uriReferenceString" },
        $anchor: { $ref: "#/$defs/anchorString" },
        $dynamicRef: { $ref: "#/$defs/uriReferenceString" },
        $dynamicAnchor: { $ref: "#/$defs/anchorString" },
        $vocabulary: {
          type: "object",
          propertyNames: { $ref: "#/$defs/uriString" },
          additionalProperties: {
            type: "boolean"
          }
        },
        $comment: {
          type: "string"
        },
        $defs: {
          type: "object",
          additionalProperties: { $dynamicRef: "#meta" }
        }
      },
      $defs: {
        anchorString: {
          type: "string",
          pattern: "^[A-Za-z_][-A-Za-z0-9._]*$"
        },
        uriString: {
          type: "string",
          format: "uri"
        },
        uriReferenceString: {
          type: "string",
          format: "uri-reference"
        }
      }
    };
  }
});

// ../node_modules/ajv/dist/refs/json-schema-2020-12/meta/format-annotation.json
var require_format_annotation = __commonJS({
  "../node_modules/ajv/dist/refs/json-schema-2020-12/meta/format-annotation.json"(exports, module) {
    module.exports = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://json-schema.org/draft/2020-12/meta/format-annotation",
      $vocabulary: {
        "https://json-schema.org/draft/2020-12/vocab/format-annotation": true
      },
      $dynamicAnchor: "meta",
      title: "Format vocabulary meta-schema for annotation results",
      type: ["object", "boolean"],
      properties: {
        format: { type: "string" }
      }
    };
  }
});

// ../node_modules/ajv/dist/refs/json-schema-2020-12/meta/meta-data.json
var require_meta_data = __commonJS({
  "../node_modules/ajv/dist/refs/json-schema-2020-12/meta/meta-data.json"(exports, module) {
    module.exports = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://json-schema.org/draft/2020-12/meta/meta-data",
      $vocabulary: {
        "https://json-schema.org/draft/2020-12/vocab/meta-data": true
      },
      $dynamicAnchor: "meta",
      title: "Meta-data vocabulary meta-schema",
      type: ["object", "boolean"],
      properties: {
        title: {
          type: "string"
        },
        description: {
          type: "string"
        },
        default: true,
        deprecated: {
          type: "boolean",
          default: false
        },
        readOnly: {
          type: "boolean",
          default: false
        },
        writeOnly: {
          type: "boolean",
          default: false
        },
        examples: {
          type: "array",
          items: true
        }
      }
    };
  }
});

// ../node_modules/ajv/dist/refs/json-schema-2020-12/meta/validation.json
var require_validation2 = __commonJS({
  "../node_modules/ajv/dist/refs/json-schema-2020-12/meta/validation.json"(exports, module) {
    module.exports = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://json-schema.org/draft/2020-12/meta/validation",
      $vocabulary: {
        "https://json-schema.org/draft/2020-12/vocab/validation": true
      },
      $dynamicAnchor: "meta",
      title: "Validation vocabulary meta-schema",
      type: ["object", "boolean"],
      properties: {
        type: {
          anyOf: [
            { $ref: "#/$defs/simpleTypes" },
            {
              type: "array",
              items: { $ref: "#/$defs/simpleTypes" },
              minItems: 1,
              uniqueItems: true
            }
          ]
        },
        const: true,
        enum: {
          type: "array",
          items: true
        },
        multipleOf: {
          type: "number",
          exclusiveMinimum: 0
        },
        maximum: {
          type: "number"
        },
        exclusiveMaximum: {
          type: "number"
        },
        minimum: {
          type: "number"
        },
        exclusiveMinimum: {
          type: "number"
        },
        maxLength: { $ref: "#/$defs/nonNegativeInteger" },
        minLength: { $ref: "#/$defs/nonNegativeIntegerDefault0" },
        pattern: {
          type: "string",
          format: "regex"
        },
        maxItems: { $ref: "#/$defs/nonNegativeInteger" },
        minItems: { $ref: "#/$defs/nonNegativeIntegerDefault0" },
        uniqueItems: {
          type: "boolean",
          default: false
        },
        maxContains: { $ref: "#/$defs/nonNegativeInteger" },
        minContains: {
          $ref: "#/$defs/nonNegativeInteger",
          default: 1
        },
        maxProperties: { $ref: "#/$defs/nonNegativeInteger" },
        minProperties: { $ref: "#/$defs/nonNegativeIntegerDefault0" },
        required: { $ref: "#/$defs/stringArray" },
        dependentRequired: {
          type: "object",
          additionalProperties: {
            $ref: "#/$defs/stringArray"
          }
        }
      },
      $defs: {
        nonNegativeInteger: {
          type: "integer",
          minimum: 0
        },
        nonNegativeIntegerDefault0: {
          $ref: "#/$defs/nonNegativeInteger",
          default: 0
        },
        simpleTypes: {
          enum: ["array", "boolean", "integer", "null", "number", "object", "string"]
        },
        stringArray: {
          type: "array",
          items: { type: "string" },
          uniqueItems: true,
          default: []
        }
      }
    };
  }
});

// ../node_modules/ajv/dist/refs/json-schema-2020-12/index.js
var require_json_schema_2020_12 = __commonJS({
  "../node_modules/ajv/dist/refs/json-schema-2020-12/index.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var metaSchema = require_schema();
    var applicator = require_applicator2();
    var unevaluated = require_unevaluated2();
    var content = require_content();
    var core = require_core3();
    var format2 = require_format_annotation();
    var metadata = require_meta_data();
    var validation = require_validation2();
    var META_SUPPORT_DATA = ["/properties"];
    function addMetaSchema2020($data) {
      ;
      [
        metaSchema,
        applicator,
        unevaluated,
        content,
        core,
        with$data(this, format2),
        metadata,
        with$data(this, validation)
      ].forEach((sch) => this.addMetaSchema(sch, void 0, false));
      return this;
      function with$data(ajv2, sch) {
        return $data ? ajv2.$dataMetaSchema(sch, META_SUPPORT_DATA) : sch;
      }
    }
    exports.default = addMetaSchema2020;
  }
});

// ../node_modules/ajv/dist/2020.js
var require__ = __commonJS({
  "../node_modules/ajv/dist/2020.js"(exports, module) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.MissingRefError = exports.ValidationError = exports.CodeGen = exports.Name = exports.nil = exports.stringify = exports.str = exports._ = exports.KeywordCxt = exports.Ajv2020 = void 0;
    var core_1 = require_core();
    var draft2020_1 = require_draft2020();
    var discriminator_1 = require_discriminator();
    var json_schema_2020_12_1 = require_json_schema_2020_12();
    var META_SCHEMA_ID = "https://json-schema.org/draft/2020-12/schema";
    var Ajv20202 = class extends core_1.default {
      constructor(opts = {}) {
        super({
          ...opts,
          dynamicRef: true,
          next: true,
          unevaluated: true
        });
      }
      _addVocabularies() {
        super._addVocabularies();
        draft2020_1.default.forEach((v) => this.addVocabulary(v));
        if (this.opts.discriminator)
          this.addKeyword(discriminator_1.default);
      }
      _addDefaultMetaSchema() {
        super._addDefaultMetaSchema();
        const { $data, meta } = this.opts;
        if (!meta)
          return;
        json_schema_2020_12_1.default.call(this, $data);
        this.refs["http://json-schema.org/schema"] = META_SCHEMA_ID;
      }
      defaultMeta() {
        return this.opts.defaultMeta = super.defaultMeta() || (this.getSchema(META_SCHEMA_ID) ? META_SCHEMA_ID : void 0);
      }
    };
    exports.Ajv2020 = Ajv20202;
    module.exports = exports = Ajv20202;
    module.exports.Ajv2020 = Ajv20202;
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.default = Ajv20202;
    var validate_1 = require_validate();
    Object.defineProperty(exports, "KeywordCxt", { enumerable: true, get: function() {
      return validate_1.KeywordCxt;
    } });
    var codegen_1 = require_codegen();
    Object.defineProperty(exports, "_", { enumerable: true, get: function() {
      return codegen_1._;
    } });
    Object.defineProperty(exports, "str", { enumerable: true, get: function() {
      return codegen_1.str;
    } });
    Object.defineProperty(exports, "stringify", { enumerable: true, get: function() {
      return codegen_1.stringify;
    } });
    Object.defineProperty(exports, "nil", { enumerable: true, get: function() {
      return codegen_1.nil;
    } });
    Object.defineProperty(exports, "Name", { enumerable: true, get: function() {
      return codegen_1.Name;
    } });
    Object.defineProperty(exports, "CodeGen", { enumerable: true, get: function() {
      return codegen_1.CodeGen;
    } });
    var validation_error_1 = require_validation_error();
    Object.defineProperty(exports, "ValidationError", { enumerable: true, get: function() {
      return validation_error_1.default;
    } });
    var ref_error_1 = require_ref_error();
    Object.defineProperty(exports, "MissingRefError", { enumerable: true, get: function() {
      return ref_error_1.default;
    } });
  }
});

// ../node_modules/ajv-formats/dist/formats.js
var require_formats = __commonJS({
  "../node_modules/ajv-formats/dist/formats.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.formatNames = exports.fastFormats = exports.fullFormats = void 0;
    function fmtDef(validate2, compare) {
      return { validate: validate2, compare };
    }
    exports.fullFormats = {
      // date: http://tools.ietf.org/html/rfc3339#section-5.6
      date: fmtDef(date, compareDate),
      // date-time: http://tools.ietf.org/html/rfc3339#section-5.6
      time: fmtDef(getTime(true), compareTime),
      "date-time": fmtDef(getDateTime(true), compareDateTime),
      "iso-time": fmtDef(getTime(), compareIsoTime),
      "iso-date-time": fmtDef(getDateTime(), compareIsoDateTime),
      // duration: https://tools.ietf.org/html/rfc3339#appendix-A
      duration: /^P(?!$)((\d+Y)?(\d+M)?(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+S)?)?|(\d+W)?)$/,
      uri,
      "uri-reference": /^(?:[a-z][a-z0-9+\-.]*:)?(?:\/?\/(?:(?:[a-z0-9\-._~!$&'()*+,;=:]|%[0-9a-f]{2})*@)?(?:\[(?:(?:(?:(?:[0-9a-f]{1,4}:){6}|::(?:[0-9a-f]{1,4}:){5}|(?:[0-9a-f]{1,4})?::(?:[0-9a-f]{1,4}:){4}|(?:(?:[0-9a-f]{1,4}:){0,1}[0-9a-f]{1,4})?::(?:[0-9a-f]{1,4}:){3}|(?:(?:[0-9a-f]{1,4}:){0,2}[0-9a-f]{1,4})?::(?:[0-9a-f]{1,4}:){2}|(?:(?:[0-9a-f]{1,4}:){0,3}[0-9a-f]{1,4})?::[0-9a-f]{1,4}:|(?:(?:[0-9a-f]{1,4}:){0,4}[0-9a-f]{1,4})?::)(?:[0-9a-f]{1,4}:[0-9a-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?))|(?:(?:[0-9a-f]{1,4}:){0,5}[0-9a-f]{1,4})?::[0-9a-f]{1,4}|(?:(?:[0-9a-f]{1,4}:){0,6}[0-9a-f]{1,4})?::)|[Vv][0-9a-f]+\.[a-z0-9\-._~!$&'()*+,;=:]+)\]|(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?)|(?:[a-z0-9\-._~!$&'"()*+,;=]|%[0-9a-f]{2})*)(?::\d*)?(?:\/(?:[a-z0-9\-._~!$&'"()*+,;=:@]|%[0-9a-f]{2})*)*|\/(?:(?:[a-z0-9\-._~!$&'"()*+,;=:@]|%[0-9a-f]{2})+(?:\/(?:[a-z0-9\-._~!$&'"()*+,;=:@]|%[0-9a-f]{2})*)*)?|(?:[a-z0-9\-._~!$&'"()*+,;=:@]|%[0-9a-f]{2})+(?:\/(?:[a-z0-9\-._~!$&'"()*+,;=:@]|%[0-9a-f]{2})*)*)?(?:\?(?:[a-z0-9\-._~!$&'"()*+,;=:@/?]|%[0-9a-f]{2})*)?(?:#(?:[a-z0-9\-._~!$&'"()*+,;=:@/?]|%[0-9a-f]{2})*)?$/i,
      // uri-template: https://tools.ietf.org/html/rfc6570
      "uri-template": /^(?:(?:[^\x00-\x20"'<>%\\^`{|}]|%[0-9a-f]{2})|\{[+#./;?&=,!@|]?(?:[a-z0-9_]|%[0-9a-f]{2})+(?::[1-9][0-9]{0,3}|\*)?(?:,(?:[a-z0-9_]|%[0-9a-f]{2})+(?::[1-9][0-9]{0,3}|\*)?)*\})*$/i,
      // For the source: https://gist.github.com/dperini/729294
      // For test cases: https://mathiasbynens.be/demo/url-regex
      url: /^(?:https?|ftp):\/\/(?:\S+(?::\S*)?@)?(?:(?!(?:10|127)(?:\.\d{1,3}){3})(?!(?:169\.254|192\.168)(?:\.\d{1,3}){2})(?!172\.(?:1[6-9]|2\d|3[0-1])(?:\.\d{1,3}){2})(?:[1-9]\d?|1\d\d|2[01]\d|22[0-3])(?:\.(?:1?\d{1,2}|2[0-4]\d|25[0-5])){2}(?:\.(?:[1-9]\d?|1\d\d|2[0-4]\d|25[0-4]))|(?:(?:[a-z0-9\u{00a1}-\u{ffff}]+-)*[a-z0-9\u{00a1}-\u{ffff}]+)(?:\.(?:[a-z0-9\u{00a1}-\u{ffff}]+-)*[a-z0-9\u{00a1}-\u{ffff}]+)*(?:\.(?:[a-z\u{00a1}-\u{ffff}]{2,})))(?::\d{2,5})?(?:\/[^\s]*)?$/iu,
      email: /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i,
      hostname: /^(?=.{1,253}\.?$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[-0-9a-z]{0,61}[0-9a-z])?)*\.?$/i,
      // optimized https://www.safaribooksonline.com/library/view/regular-expressions-cookbook/9780596802837/ch07s16.html
      ipv4: /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/,
      ipv6: /^((([0-9a-f]{1,4}:){7}([0-9a-f]{1,4}|:))|(([0-9a-f]{1,4}:){6}(:[0-9a-f]{1,4}|((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3})|:))|(([0-9a-f]{1,4}:){5}(((:[0-9a-f]{1,4}){1,2})|:((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3})|:))|(([0-9a-f]{1,4}:){4}(((:[0-9a-f]{1,4}){1,3})|((:[0-9a-f]{1,4})?:((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}))|:))|(([0-9a-f]{1,4}:){3}(((:[0-9a-f]{1,4}){1,4})|((:[0-9a-f]{1,4}){0,2}:((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}))|:))|(([0-9a-f]{1,4}:){2}(((:[0-9a-f]{1,4}){1,5})|((:[0-9a-f]{1,4}){0,3}:((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}))|:))|(([0-9a-f]{1,4}:){1}(((:[0-9a-f]{1,4}){1,6})|((:[0-9a-f]{1,4}){0,4}:((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}))|:))|(:(((:[0-9a-f]{1,4}){1,7})|((:[0-9a-f]{1,4}){0,5}:((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}))|:)))$/i,
      regex,
      // uuid: http://tools.ietf.org/html/rfc4122
      uuid: /^(?:urn:uuid:)?[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i,
      // JSON-pointer: https://tools.ietf.org/html/rfc6901
      // uri fragment: https://tools.ietf.org/html/rfc3986#appendix-A
      "json-pointer": /^(?:\/(?:[^~/]|~0|~1)*)*$/,
      "json-pointer-uri-fragment": /^#(?:\/(?:[a-z0-9_\-.!$&'()*+,;:=@]|%[0-9a-f]{2}|~0|~1)*)*$/i,
      // relative JSON-pointer: http://tools.ietf.org/html/draft-luff-relative-json-pointer-00
      "relative-json-pointer": /^(?:0|[1-9][0-9]*)(?:#|(?:\/(?:[^~/]|~0|~1)*)*)$/,
      // the following formats are used by the openapi specification: https://spec.openapis.org/oas/v3.0.0#data-types
      // byte: https://github.com/miguelmota/is-base64
      byte,
      // signed 32 bit integer
      int32: { type: "number", validate: validateInt32 },
      // signed 64 bit integer
      int64: { type: "number", validate: validateInt64 },
      // C-type float
      float: { type: "number", validate: validateNumber },
      // C-type double
      double: { type: "number", validate: validateNumber },
      // hint to the UI to hide input strings
      password: true,
      // unchecked string payload
      binary: true
    };
    exports.fastFormats = {
      ...exports.fullFormats,
      date: fmtDef(/^\d\d\d\d-[0-1]\d-[0-3]\d$/, compareDate),
      time: fmtDef(/^(?:[0-2]\d:[0-5]\d:[0-5]\d|23:59:60)(?:\.\d+)?(?:z|[+-]\d\d(?::?\d\d)?)$/i, compareTime),
      "date-time": fmtDef(/^\d\d\d\d-[0-1]\d-[0-3]\dt(?:[0-2]\d:[0-5]\d:[0-5]\d|23:59:60)(?:\.\d+)?(?:z|[+-]\d\d(?::?\d\d)?)$/i, compareDateTime),
      "iso-time": fmtDef(/^(?:[0-2]\d:[0-5]\d:[0-5]\d|23:59:60)(?:\.\d+)?(?:z|[+-]\d\d(?::?\d\d)?)?$/i, compareIsoTime),
      "iso-date-time": fmtDef(/^\d\d\d\d-[0-1]\d-[0-3]\d[t\s](?:[0-2]\d:[0-5]\d:[0-5]\d|23:59:60)(?:\.\d+)?(?:z|[+-]\d\d(?::?\d\d)?)?$/i, compareIsoDateTime),
      // uri: https://github.com/mafintosh/is-my-json-valid/blob/master/formats.js
      uri: /^(?:[a-z][a-z0-9+\-.]*:)(?:\/?\/)?[^\s]*$/i,
      "uri-reference": /^(?:(?:[a-z][a-z0-9+\-.]*:)?\/?\/)?(?:[^\\\s#][^\s#]*)?(?:#[^\\\s]*)?$/i,
      // email (sources from jsen validator):
      // http://stackoverflow.com/questions/201323/using-a-regular-expression-to-validate-an-email-address#answer-8829363
      // http://www.w3.org/TR/html5/forms.html#valid-e-mail-address (search for 'wilful violation')
      email: /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i
    };
    exports.formatNames = Object.keys(exports.fullFormats);
    function isLeapYear(year) {
      return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    }
    var DATE = /^(\d\d\d\d)-(\d\d)-(\d\d)$/;
    var DAYS = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    function date(str) {
      const matches = DATE.exec(str);
      if (!matches)
        return false;
      const year = +matches[1];
      const month = +matches[2];
      const day = +matches[3];
      return month >= 1 && month <= 12 && day >= 1 && day <= (month === 2 && isLeapYear(year) ? 29 : DAYS[month]);
    }
    function compareDate(d1, d2) {
      if (!(d1 && d2))
        return void 0;
      if (d1 > d2)
        return 1;
      if (d1 < d2)
        return -1;
      return 0;
    }
    var TIME = /^(\d\d):(\d\d):(\d\d(?:\.\d+)?)(z|([+-])(\d\d)(?::?(\d\d))?)?$/i;
    function getTime(strictTimeZone) {
      return function time(str) {
        const matches = TIME.exec(str);
        if (!matches)
          return false;
        const hr = +matches[1];
        const min = +matches[2];
        const sec = +matches[3];
        const tz = matches[4];
        const tzSign = matches[5] === "-" ? -1 : 1;
        const tzH = +(matches[6] || 0);
        const tzM = +(matches[7] || 0);
        if (tzH > 23 || tzM > 59 || strictTimeZone && !tz)
          return false;
        if (hr <= 23 && min <= 59 && sec < 60)
          return true;
        const utcMin = min - tzM * tzSign;
        const utcHr = hr - tzH * tzSign - (utcMin < 0 ? 1 : 0);
        return (utcHr === 23 || utcHr === -1) && (utcMin === 59 || utcMin === -1) && sec < 61;
      };
    }
    function compareTime(s1, s2) {
      if (!(s1 && s2))
        return void 0;
      const t1 = (/* @__PURE__ */ new Date("2020-01-01T" + s1)).valueOf();
      const t2 = (/* @__PURE__ */ new Date("2020-01-01T" + s2)).valueOf();
      if (!(t1 && t2))
        return void 0;
      return t1 - t2;
    }
    function compareIsoTime(t1, t2) {
      if (!(t1 && t2))
        return void 0;
      const a1 = TIME.exec(t1);
      const a2 = TIME.exec(t2);
      if (!(a1 && a2))
        return void 0;
      t1 = a1[1] + a1[2] + a1[3];
      t2 = a2[1] + a2[2] + a2[3];
      if (t1 > t2)
        return 1;
      if (t1 < t2)
        return -1;
      return 0;
    }
    var DATE_TIME_SEPARATOR = /t|\s/i;
    function getDateTime(strictTimeZone) {
      const time = getTime(strictTimeZone);
      return function date_time(str) {
        const dateTime = str.split(DATE_TIME_SEPARATOR);
        return dateTime.length === 2 && date(dateTime[0]) && time(dateTime[1]);
      };
    }
    function compareDateTime(dt1, dt2) {
      if (!(dt1 && dt2))
        return void 0;
      const d1 = new Date(dt1).valueOf();
      const d2 = new Date(dt2).valueOf();
      if (!(d1 && d2))
        return void 0;
      return d1 - d2;
    }
    function compareIsoDateTime(dt1, dt2) {
      if (!(dt1 && dt2))
        return void 0;
      const [d1, t1] = dt1.split(DATE_TIME_SEPARATOR);
      const [d2, t2] = dt2.split(DATE_TIME_SEPARATOR);
      const res = compareDate(d1, d2);
      if (res === void 0)
        return void 0;
      return res || compareTime(t1, t2);
    }
    var NOT_URI_FRAGMENT = /\/|:/;
    var URI = /^(?:[a-z][a-z0-9+\-.]*:)(?:\/?\/(?:(?:[a-z0-9\-._~!$&'()*+,;=:]|%[0-9a-f]{2})*@)?(?:\[(?:(?:(?:(?:[0-9a-f]{1,4}:){6}|::(?:[0-9a-f]{1,4}:){5}|(?:[0-9a-f]{1,4})?::(?:[0-9a-f]{1,4}:){4}|(?:(?:[0-9a-f]{1,4}:){0,1}[0-9a-f]{1,4})?::(?:[0-9a-f]{1,4}:){3}|(?:(?:[0-9a-f]{1,4}:){0,2}[0-9a-f]{1,4})?::(?:[0-9a-f]{1,4}:){2}|(?:(?:[0-9a-f]{1,4}:){0,3}[0-9a-f]{1,4})?::[0-9a-f]{1,4}:|(?:(?:[0-9a-f]{1,4}:){0,4}[0-9a-f]{1,4})?::)(?:[0-9a-f]{1,4}:[0-9a-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?))|(?:(?:[0-9a-f]{1,4}:){0,5}[0-9a-f]{1,4})?::[0-9a-f]{1,4}|(?:(?:[0-9a-f]{1,4}:){0,6}[0-9a-f]{1,4})?::)|[Vv][0-9a-f]+\.[a-z0-9\-._~!$&'()*+,;=:]+)\]|(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?)|(?:[a-z0-9\-._~!$&'()*+,;=]|%[0-9a-f]{2})*)(?::\d*)?(?:\/(?:[a-z0-9\-._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*|\/(?:(?:[a-z0-9\-._~!$&'()*+,;=:@]|%[0-9a-f]{2})+(?:\/(?:[a-z0-9\-._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*)?|(?:[a-z0-9\-._~!$&'()*+,;=:@]|%[0-9a-f]{2})+(?:\/(?:[a-z0-9\-._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*)(?:\?(?:[a-z0-9\-._~!$&'()*+,;=:@/?]|%[0-9a-f]{2})*)?(?:#(?:[a-z0-9\-._~!$&'()*+,;=:@/?]|%[0-9a-f]{2})*)?$/i;
    function uri(str) {
      return NOT_URI_FRAGMENT.test(str) && URI.test(str);
    }
    var BYTE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/gm;
    function byte(str) {
      BYTE.lastIndex = 0;
      return BYTE.test(str);
    }
    var MIN_INT32 = -(2 ** 31);
    var MAX_INT32 = 2 ** 31 - 1;
    function validateInt32(value) {
      return Number.isInteger(value) && value <= MAX_INT32 && value >= MIN_INT32;
    }
    function validateInt64(value) {
      return Number.isInteger(value);
    }
    function validateNumber() {
      return true;
    }
    var Z_ANCHOR = /[^\\]\\Z/;
    function regex(str) {
      if (Z_ANCHOR.test(str))
        return false;
      try {
        new RegExp(str);
        return true;
      } catch (e) {
        return false;
      }
    }
  }
});

// ../node_modules/ajv/dist/vocabularies/draft7.js
var require_draft7 = __commonJS({
  "../node_modules/ajv/dist/vocabularies/draft7.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var core_1 = require_core2();
    var validation_1 = require_validation();
    var applicator_1 = require_applicator();
    var format_1 = require_format2();
    var metadata_1 = require_metadata();
    var draft7Vocabularies = [
      core_1.default,
      validation_1.default,
      (0, applicator_1.default)(),
      format_1.default,
      metadata_1.metadataVocabulary,
      metadata_1.contentVocabulary
    ];
    exports.default = draft7Vocabularies;
  }
});

// ../node_modules/ajv/dist/refs/json-schema-draft-07.json
var require_json_schema_draft_07 = __commonJS({
  "../node_modules/ajv/dist/refs/json-schema-draft-07.json"(exports, module) {
    module.exports = {
      $schema: "http://json-schema.org/draft-07/schema#",
      $id: "http://json-schema.org/draft-07/schema#",
      title: "Core schema meta-schema",
      definitions: {
        schemaArray: {
          type: "array",
          minItems: 1,
          items: { $ref: "#" }
        },
        nonNegativeInteger: {
          type: "integer",
          minimum: 0
        },
        nonNegativeIntegerDefault0: {
          allOf: [{ $ref: "#/definitions/nonNegativeInteger" }, { default: 0 }]
        },
        simpleTypes: {
          enum: ["array", "boolean", "integer", "null", "number", "object", "string"]
        },
        stringArray: {
          type: "array",
          items: { type: "string" },
          uniqueItems: true,
          default: []
        }
      },
      type: ["object", "boolean"],
      properties: {
        $id: {
          type: "string",
          format: "uri-reference"
        },
        $schema: {
          type: "string",
          format: "uri"
        },
        $ref: {
          type: "string",
          format: "uri-reference"
        },
        $comment: {
          type: "string"
        },
        title: {
          type: "string"
        },
        description: {
          type: "string"
        },
        default: true,
        readOnly: {
          type: "boolean",
          default: false
        },
        examples: {
          type: "array",
          items: true
        },
        multipleOf: {
          type: "number",
          exclusiveMinimum: 0
        },
        maximum: {
          type: "number"
        },
        exclusiveMaximum: {
          type: "number"
        },
        minimum: {
          type: "number"
        },
        exclusiveMinimum: {
          type: "number"
        },
        maxLength: { $ref: "#/definitions/nonNegativeInteger" },
        minLength: { $ref: "#/definitions/nonNegativeIntegerDefault0" },
        pattern: {
          type: "string",
          format: "regex"
        },
        additionalItems: { $ref: "#" },
        items: {
          anyOf: [{ $ref: "#" }, { $ref: "#/definitions/schemaArray" }],
          default: true
        },
        maxItems: { $ref: "#/definitions/nonNegativeInteger" },
        minItems: { $ref: "#/definitions/nonNegativeIntegerDefault0" },
        uniqueItems: {
          type: "boolean",
          default: false
        },
        contains: { $ref: "#" },
        maxProperties: { $ref: "#/definitions/nonNegativeInteger" },
        minProperties: { $ref: "#/definitions/nonNegativeIntegerDefault0" },
        required: { $ref: "#/definitions/stringArray" },
        additionalProperties: { $ref: "#" },
        definitions: {
          type: "object",
          additionalProperties: { $ref: "#" },
          default: {}
        },
        properties: {
          type: "object",
          additionalProperties: { $ref: "#" },
          default: {}
        },
        patternProperties: {
          type: "object",
          additionalProperties: { $ref: "#" },
          propertyNames: { format: "regex" },
          default: {}
        },
        dependencies: {
          type: "object",
          additionalProperties: {
            anyOf: [{ $ref: "#" }, { $ref: "#/definitions/stringArray" }]
          }
        },
        propertyNames: { $ref: "#" },
        const: true,
        enum: {
          type: "array",
          items: true,
          minItems: 1,
          uniqueItems: true
        },
        type: {
          anyOf: [
            { $ref: "#/definitions/simpleTypes" },
            {
              type: "array",
              items: { $ref: "#/definitions/simpleTypes" },
              minItems: 1,
              uniqueItems: true
            }
          ]
        },
        format: { type: "string" },
        contentMediaType: { type: "string" },
        contentEncoding: { type: "string" },
        if: { $ref: "#" },
        then: { $ref: "#" },
        else: { $ref: "#" },
        allOf: { $ref: "#/definitions/schemaArray" },
        anyOf: { $ref: "#/definitions/schemaArray" },
        oneOf: { $ref: "#/definitions/schemaArray" },
        not: { $ref: "#" }
      },
      default: true
    };
  }
});

// ../node_modules/ajv/dist/ajv.js
var require_ajv = __commonJS({
  "../node_modules/ajv/dist/ajv.js"(exports, module) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.MissingRefError = exports.ValidationError = exports.CodeGen = exports.Name = exports.nil = exports.stringify = exports.str = exports._ = exports.KeywordCxt = exports.Ajv = void 0;
    var core_1 = require_core();
    var draft7_1 = require_draft7();
    var discriminator_1 = require_discriminator();
    var draft7MetaSchema = require_json_schema_draft_07();
    var META_SUPPORT_DATA = ["/properties"];
    var META_SCHEMA_ID = "http://json-schema.org/draft-07/schema";
    var Ajv = class extends core_1.default {
      _addVocabularies() {
        super._addVocabularies();
        draft7_1.default.forEach((v) => this.addVocabulary(v));
        if (this.opts.discriminator)
          this.addKeyword(discriminator_1.default);
      }
      _addDefaultMetaSchema() {
        super._addDefaultMetaSchema();
        if (!this.opts.meta)
          return;
        const metaSchema = this.opts.$data ? this.$dataMetaSchema(draft7MetaSchema, META_SUPPORT_DATA) : draft7MetaSchema;
        this.addMetaSchema(metaSchema, META_SCHEMA_ID, false);
        this.refs["http://json-schema.org/schema"] = META_SCHEMA_ID;
      }
      defaultMeta() {
        return this.opts.defaultMeta = super.defaultMeta() || (this.getSchema(META_SCHEMA_ID) ? META_SCHEMA_ID : void 0);
      }
    };
    exports.Ajv = Ajv;
    module.exports = exports = Ajv;
    module.exports.Ajv = Ajv;
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.default = Ajv;
    var validate_1 = require_validate();
    Object.defineProperty(exports, "KeywordCxt", { enumerable: true, get: function() {
      return validate_1.KeywordCxt;
    } });
    var codegen_1 = require_codegen();
    Object.defineProperty(exports, "_", { enumerable: true, get: function() {
      return codegen_1._;
    } });
    Object.defineProperty(exports, "str", { enumerable: true, get: function() {
      return codegen_1.str;
    } });
    Object.defineProperty(exports, "stringify", { enumerable: true, get: function() {
      return codegen_1.stringify;
    } });
    Object.defineProperty(exports, "nil", { enumerable: true, get: function() {
      return codegen_1.nil;
    } });
    Object.defineProperty(exports, "Name", { enumerable: true, get: function() {
      return codegen_1.Name;
    } });
    Object.defineProperty(exports, "CodeGen", { enumerable: true, get: function() {
      return codegen_1.CodeGen;
    } });
    var validation_error_1 = require_validation_error();
    Object.defineProperty(exports, "ValidationError", { enumerable: true, get: function() {
      return validation_error_1.default;
    } });
    var ref_error_1 = require_ref_error();
    Object.defineProperty(exports, "MissingRefError", { enumerable: true, get: function() {
      return ref_error_1.default;
    } });
  }
});

// ../node_modules/ajv-formats/dist/limit.js
var require_limit = __commonJS({
  "../node_modules/ajv-formats/dist/limit.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.formatLimitDefinition = void 0;
    var ajv_1 = require_ajv();
    var codegen_1 = require_codegen();
    var ops = codegen_1.operators;
    var KWDs = {
      formatMaximum: { okStr: "<=", ok: ops.LTE, fail: ops.GT },
      formatMinimum: { okStr: ">=", ok: ops.GTE, fail: ops.LT },
      formatExclusiveMaximum: { okStr: "<", ok: ops.LT, fail: ops.GTE },
      formatExclusiveMinimum: { okStr: ">", ok: ops.GT, fail: ops.LTE }
    };
    var error = {
      message: ({ keyword, schemaCode }) => (0, codegen_1.str)`should be ${KWDs[keyword].okStr} ${schemaCode}`,
      params: ({ keyword, schemaCode }) => (0, codegen_1._)`{comparison: ${KWDs[keyword].okStr}, limit: ${schemaCode}}`
    };
    exports.formatLimitDefinition = {
      keyword: Object.keys(KWDs),
      type: "string",
      schemaType: "string",
      $data: true,
      error,
      code(cxt) {
        const { gen, data, schemaCode, keyword, it } = cxt;
        const { opts, self } = it;
        if (!opts.validateFormats)
          return;
        const fCxt = new ajv_1.KeywordCxt(it, self.RULES.all.format.definition, "format");
        if (fCxt.$data)
          validate$DataFormat();
        else
          validateFormat();
        function validate$DataFormat() {
          const fmts = gen.scopeValue("formats", {
            ref: self.formats,
            code: opts.code.formats
          });
          const fmt = gen.const("fmt", (0, codegen_1._)`${fmts}[${fCxt.schemaCode}]`);
          cxt.fail$data((0, codegen_1.or)((0, codegen_1._)`typeof ${fmt} != "object"`, (0, codegen_1._)`${fmt} instanceof RegExp`, (0, codegen_1._)`typeof ${fmt}.compare != "function"`, compareCode(fmt)));
        }
        function validateFormat() {
          const format2 = fCxt.schema;
          const fmtDef = self.formats[format2];
          if (!fmtDef || fmtDef === true)
            return;
          if (typeof fmtDef != "object" || fmtDef instanceof RegExp || typeof fmtDef.compare != "function") {
            throw new Error(`"${keyword}": format "${format2}" does not define "compare" function`);
          }
          const fmt = gen.scopeValue("formats", {
            key: format2,
            ref: fmtDef,
            code: opts.code.formats ? (0, codegen_1._)`${opts.code.formats}${(0, codegen_1.getProperty)(format2)}` : void 0
          });
          cxt.fail$data(compareCode(fmt));
        }
        function compareCode(fmt) {
          return (0, codegen_1._)`${fmt}.compare(${data}, ${schemaCode}) ${KWDs[keyword].fail} 0`;
        }
      },
      dependencies: ["format"]
    };
    var formatLimitPlugin = (ajv2) => {
      ajv2.addKeyword(exports.formatLimitDefinition);
      return ajv2;
    };
    exports.default = formatLimitPlugin;
  }
});

// ../node_modules/ajv-formats/dist/index.js
var require_dist = __commonJS({
  "../node_modules/ajv-formats/dist/index.js"(exports, module) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var formats_1 = require_formats();
    var limit_1 = require_limit();
    var codegen_1 = require_codegen();
    var fullName = new codegen_1.Name("fullFormats");
    var fastName = new codegen_1.Name("fastFormats");
    var formatsPlugin = (ajv2, opts = { keywords: true }) => {
      if (Array.isArray(opts)) {
        addFormats2(ajv2, opts, formats_1.fullFormats, fullName);
        return ajv2;
      }
      const [formats, exportName] = opts.mode === "fast" ? [formats_1.fastFormats, fastName] : [formats_1.fullFormats, fullName];
      const list = opts.formats || formats_1.formatNames;
      addFormats2(ajv2, list, formats, exportName);
      if (opts.keywords)
        (0, limit_1.default)(ajv2);
      return ajv2;
    };
    formatsPlugin.get = (name, mode = "full") => {
      const formats = mode === "fast" ? formats_1.fastFormats : formats_1.fullFormats;
      const f = formats[name];
      if (!f)
        throw new Error(`Unknown format "${name}"`);
      return f;
    };
    function addFormats2(ajv2, list, fs, exportName) {
      var _a;
      var _b;
      (_a = (_b = ajv2.opts.code).formats) !== null && _a !== void 0 ? _a : _b.formats = (0, codegen_1._)`require("ajv-formats/dist/formats").${exportName}`;
      for (const f of list)
        ajv2.addFormat(f, fs[f]);
    }
    module.exports = exports = formatsPlugin;
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.default = formatsPlugin;
  }
});

// ../node_modules/yaml/dist/nodes/identity.js
var require_identity = __commonJS({
  "../node_modules/yaml/dist/nodes/identity.js"(exports) {
    "use strict";
    var ALIAS = /* @__PURE__ */ Symbol.for("yaml.alias");
    var DOC = /* @__PURE__ */ Symbol.for("yaml.document");
    var MAP = /* @__PURE__ */ Symbol.for("yaml.map");
    var PAIR = /* @__PURE__ */ Symbol.for("yaml.pair");
    var SCALAR = /* @__PURE__ */ Symbol.for("yaml.scalar");
    var SEQ = /* @__PURE__ */ Symbol.for("yaml.seq");
    var NODE_TYPE = /* @__PURE__ */ Symbol.for("yaml.node.type");
    var isAlias = (node) => !!node && typeof node === "object" && node[NODE_TYPE] === ALIAS;
    var isDocument = (node) => !!node && typeof node === "object" && node[NODE_TYPE] === DOC;
    var isMap = (node) => !!node && typeof node === "object" && node[NODE_TYPE] === MAP;
    var isPair = (node) => !!node && typeof node === "object" && node[NODE_TYPE] === PAIR;
    var isScalar = (node) => !!node && typeof node === "object" && node[NODE_TYPE] === SCALAR;
    var isSeq = (node) => !!node && typeof node === "object" && node[NODE_TYPE] === SEQ;
    function isCollection(node) {
      if (node && typeof node === "object")
        switch (node[NODE_TYPE]) {
          case MAP:
          case SEQ:
            return true;
        }
      return false;
    }
    function isNode(node) {
      if (node && typeof node === "object")
        switch (node[NODE_TYPE]) {
          case ALIAS:
          case MAP:
          case SCALAR:
          case SEQ:
            return true;
        }
      return false;
    }
    var hasAnchor = (node) => (isScalar(node) || isCollection(node)) && !!node.anchor;
    exports.ALIAS = ALIAS;
    exports.DOC = DOC;
    exports.MAP = MAP;
    exports.NODE_TYPE = NODE_TYPE;
    exports.PAIR = PAIR;
    exports.SCALAR = SCALAR;
    exports.SEQ = SEQ;
    exports.hasAnchor = hasAnchor;
    exports.isAlias = isAlias;
    exports.isCollection = isCollection;
    exports.isDocument = isDocument;
    exports.isMap = isMap;
    exports.isNode = isNode;
    exports.isPair = isPair;
    exports.isScalar = isScalar;
    exports.isSeq = isSeq;
  }
});

// ../node_modules/yaml/dist/visit.js
var require_visit = __commonJS({
  "../node_modules/yaml/dist/visit.js"(exports) {
    "use strict";
    var identity = require_identity();
    var BREAK = /* @__PURE__ */ Symbol("break visit");
    var SKIP = /* @__PURE__ */ Symbol("skip children");
    var REMOVE = /* @__PURE__ */ Symbol("remove node");
    function visit(node, visitor) {
      const visitor_ = initVisitor(visitor);
      if (identity.isDocument(node)) {
        const cd = visit_(null, node.contents, visitor_, Object.freeze([node]));
        if (cd === REMOVE)
          node.contents = null;
      } else
        visit_(null, node, visitor_, Object.freeze([]));
    }
    visit.BREAK = BREAK;
    visit.SKIP = SKIP;
    visit.REMOVE = REMOVE;
    function visit_(key, node, visitor, path2) {
      const ctrl = callVisitor(key, node, visitor, path2);
      if (identity.isNode(ctrl) || identity.isPair(ctrl)) {
        replaceNode(key, path2, ctrl);
        return visit_(key, ctrl, visitor, path2);
      }
      if (typeof ctrl !== "symbol") {
        if (identity.isCollection(node)) {
          path2 = Object.freeze(path2.concat(node));
          for (let i = 0; i < node.items.length; ++i) {
            const ci = visit_(i, node.items[i], visitor, path2);
            if (typeof ci === "number")
              i = ci - 1;
            else if (ci === BREAK)
              return BREAK;
            else if (ci === REMOVE) {
              node.items.splice(i, 1);
              i -= 1;
            }
          }
        } else if (identity.isPair(node)) {
          path2 = Object.freeze(path2.concat(node));
          const ck = visit_("key", node.key, visitor, path2);
          if (ck === BREAK)
            return BREAK;
          else if (ck === REMOVE)
            node.key = null;
          const cv = visit_("value", node.value, visitor, path2);
          if (cv === BREAK)
            return BREAK;
          else if (cv === REMOVE)
            node.value = null;
        }
      }
      return ctrl;
    }
    async function visitAsync(node, visitor) {
      const visitor_ = initVisitor(visitor);
      if (identity.isDocument(node)) {
        const cd = await visitAsync_(null, node.contents, visitor_, Object.freeze([node]));
        if (cd === REMOVE)
          node.contents = null;
      } else
        await visitAsync_(null, node, visitor_, Object.freeze([]));
    }
    visitAsync.BREAK = BREAK;
    visitAsync.SKIP = SKIP;
    visitAsync.REMOVE = REMOVE;
    async function visitAsync_(key, node, visitor, path2) {
      const ctrl = await callVisitor(key, node, visitor, path2);
      if (identity.isNode(ctrl) || identity.isPair(ctrl)) {
        replaceNode(key, path2, ctrl);
        return visitAsync_(key, ctrl, visitor, path2);
      }
      if (typeof ctrl !== "symbol") {
        if (identity.isCollection(node)) {
          path2 = Object.freeze(path2.concat(node));
          for (let i = 0; i < node.items.length; ++i) {
            const ci = await visitAsync_(i, node.items[i], visitor, path2);
            if (typeof ci === "number")
              i = ci - 1;
            else if (ci === BREAK)
              return BREAK;
            else if (ci === REMOVE) {
              node.items.splice(i, 1);
              i -= 1;
            }
          }
        } else if (identity.isPair(node)) {
          path2 = Object.freeze(path2.concat(node));
          const ck = await visitAsync_("key", node.key, visitor, path2);
          if (ck === BREAK)
            return BREAK;
          else if (ck === REMOVE)
            node.key = null;
          const cv = await visitAsync_("value", node.value, visitor, path2);
          if (cv === BREAK)
            return BREAK;
          else if (cv === REMOVE)
            node.value = null;
        }
      }
      return ctrl;
    }
    function initVisitor(visitor) {
      if (typeof visitor === "object" && (visitor.Collection || visitor.Node || visitor.Value)) {
        return Object.assign({
          Alias: visitor.Node,
          Map: visitor.Node,
          Scalar: visitor.Node,
          Seq: visitor.Node
        }, visitor.Value && {
          Map: visitor.Value,
          Scalar: visitor.Value,
          Seq: visitor.Value
        }, visitor.Collection && {
          Map: visitor.Collection,
          Seq: visitor.Collection
        }, visitor);
      }
      return visitor;
    }
    function callVisitor(key, node, visitor, path2) {
      if (typeof visitor === "function")
        return visitor(key, node, path2);
      if (identity.isMap(node))
        return visitor.Map?.(key, node, path2);
      if (identity.isSeq(node))
        return visitor.Seq?.(key, node, path2);
      if (identity.isPair(node))
        return visitor.Pair?.(key, node, path2);
      if (identity.isScalar(node))
        return visitor.Scalar?.(key, node, path2);
      if (identity.isAlias(node))
        return visitor.Alias?.(key, node, path2);
      return void 0;
    }
    function replaceNode(key, path2, node) {
      const parent = path2[path2.length - 1];
      if (identity.isCollection(parent)) {
        parent.items[key] = node;
      } else if (identity.isPair(parent)) {
        if (key === "key")
          parent.key = node;
        else
          parent.value = node;
      } else if (identity.isDocument(parent)) {
        parent.contents = node;
      } else {
        const pt = identity.isAlias(parent) ? "alias" : "scalar";
        throw new Error(`Cannot replace node with ${pt} parent`);
      }
    }
    exports.visit = visit;
    exports.visitAsync = visitAsync;
  }
});

// ../node_modules/yaml/dist/doc/directives.js
var require_directives = __commonJS({
  "../node_modules/yaml/dist/doc/directives.js"(exports) {
    "use strict";
    var identity = require_identity();
    var visit = require_visit();
    var escapeChars = {
      "!": "%21",
      ",": "%2C",
      "[": "%5B",
      "]": "%5D",
      "{": "%7B",
      "}": "%7D"
    };
    var escapeTagName = (tn) => tn.replace(/[!,[\]{}]/g, (ch) => escapeChars[ch]);
    var Directives = class _Directives {
      constructor(yaml, tags) {
        this.docStart = null;
        this.docEnd = false;
        this.yaml = Object.assign({}, _Directives.defaultYaml, yaml);
        this.tags = Object.assign({}, _Directives.defaultTags, tags);
      }
      clone() {
        const copy = new _Directives(this.yaml, this.tags);
        copy.docStart = this.docStart;
        return copy;
      }
      /**
       * During parsing, get a Directives instance for the current document and
       * update the stream state according to the current version's spec.
       */
      atDocument() {
        const res = new _Directives(this.yaml, this.tags);
        switch (this.yaml.version) {
          case "1.1":
            this.atNextDocument = true;
            break;
          case "1.2":
            this.atNextDocument = false;
            this.yaml = {
              explicit: _Directives.defaultYaml.explicit,
              version: "1.2"
            };
            this.tags = Object.assign({}, _Directives.defaultTags);
            break;
        }
        return res;
      }
      /**
       * @param onError - May be called even if the action was successful
       * @returns `true` on success
       */
      add(line, onError) {
        if (this.atNextDocument) {
          this.yaml = { explicit: _Directives.defaultYaml.explicit, version: "1.1" };
          this.tags = Object.assign({}, _Directives.defaultTags);
          this.atNextDocument = false;
        }
        const parts = line.trim().split(/[ \t]+/);
        const name = parts.shift();
        switch (name) {
          case "%TAG": {
            if (parts.length !== 2) {
              onError(0, "%TAG directive should contain exactly two parts");
              if (parts.length < 2)
                return false;
            }
            const [handle, prefix2] = parts;
            this.tags[handle] = prefix2;
            return true;
          }
          case "%YAML": {
            this.yaml.explicit = true;
            if (parts.length !== 1) {
              onError(0, "%YAML directive should contain exactly one part");
              return false;
            }
            const [version] = parts;
            if (version === "1.1" || version === "1.2") {
              this.yaml.version = version;
              return true;
            } else {
              const isValid = /^\d+\.\d+$/.test(version);
              onError(6, `Unsupported YAML version ${version}`, isValid);
              return false;
            }
          }
          default:
            onError(0, `Unknown directive ${name}`, true);
            return false;
        }
      }
      /**
       * Resolves a tag, matching handles to those defined in %TAG directives.
       *
       * @returns Resolved tag, which may also be the non-specific tag `'!'` or a
       *   `'!local'` tag, or `null` if unresolvable.
       */
      tagName(source, onError) {
        if (source === "!")
          return "!";
        if (source[0] !== "!") {
          onError(`Not a valid tag: ${source}`);
          return null;
        }
        if (source[1] === "<") {
          const verbatim = source.slice(2, -1);
          if (verbatim === "!" || verbatim === "!!") {
            onError(`Verbatim tags aren't resolved, so ${source} is invalid.`);
            return null;
          }
          if (source[source.length - 1] !== ">")
            onError("Verbatim tags must end with a >");
          return verbatim;
        }
        const [, handle, suffix] = source.match(/^(.*!)([^!]*)$/s);
        if (!suffix)
          onError(`The ${source} tag has no suffix`);
        const prefix2 = this.tags[handle];
        if (prefix2) {
          try {
            return prefix2 + decodeURIComponent(suffix);
          } catch (error) {
            onError(String(error));
            return null;
          }
        }
        if (handle === "!")
          return source;
        onError(`Could not resolve tag: ${source}`);
        return null;
      }
      /**
       * Given a fully resolved tag, returns its printable string form,
       * taking into account current tag prefixes and defaults.
       */
      tagString(tag) {
        for (const [handle, prefix2] of Object.entries(this.tags)) {
          if (tag.startsWith(prefix2))
            return handle + escapeTagName(tag.substring(prefix2.length));
        }
        return tag[0] === "!" ? tag : `!<${tag}>`;
      }
      toString(doc) {
        const lines = this.yaml.explicit ? [`%YAML ${this.yaml.version || "1.2"}`] : [];
        const tagEntries = Object.entries(this.tags);
        let tagNames;
        if (doc && tagEntries.length > 0 && identity.isNode(doc.contents)) {
          const tags = {};
          visit.visit(doc.contents, (_key, node) => {
            if (identity.isNode(node) && node.tag)
              tags[node.tag] = true;
          });
          tagNames = Object.keys(tags);
        } else
          tagNames = [];
        for (const [handle, prefix2] of tagEntries) {
          if (handle === "!!" && prefix2 === "tag:yaml.org,2002:")
            continue;
          if (!doc || tagNames.some((tn) => tn.startsWith(prefix2)))
            lines.push(`%TAG ${handle} ${prefix2}`);
        }
        return lines.join("\n");
      }
    };
    Directives.defaultYaml = { explicit: false, version: "1.2" };
    Directives.defaultTags = { "!!": "tag:yaml.org,2002:" };
    exports.Directives = Directives;
  }
});

// ../node_modules/yaml/dist/doc/anchors.js
var require_anchors = __commonJS({
  "../node_modules/yaml/dist/doc/anchors.js"(exports) {
    "use strict";
    var identity = require_identity();
    var visit = require_visit();
    function anchorIsValid(anchor) {
      if (/[\x00-\x19\s,[\]{}]/.test(anchor)) {
        const sa = JSON.stringify(anchor);
        const msg = `Anchor must not contain whitespace or control characters: ${sa}`;
        throw new Error(msg);
      }
      return true;
    }
    function anchorNames(root) {
      const anchors = /* @__PURE__ */ new Set();
      visit.visit(root, {
        Value(_key, node) {
          if (node.anchor)
            anchors.add(node.anchor);
        }
      });
      return anchors;
    }
    function findNewAnchor(prefix2, exclude) {
      for (let i = 1; true; ++i) {
        const name = `${prefix2}${i}`;
        if (!exclude.has(name))
          return name;
      }
    }
    function createNodeAnchors(doc, prefix2) {
      const aliasObjects = [];
      const sourceObjects = /* @__PURE__ */ new Map();
      let prevAnchors = null;
      return {
        onAnchor: (source) => {
          aliasObjects.push(source);
          prevAnchors ?? (prevAnchors = anchorNames(doc));
          const anchor = findNewAnchor(prefix2, prevAnchors);
          prevAnchors.add(anchor);
          return anchor;
        },
        /**
         * With circular references, the source node is only resolved after all
         * of its child nodes are. This is why anchors are set only after all of
         * the nodes have been created.
         */
        setAnchors: () => {
          for (const source of aliasObjects) {
            const ref = sourceObjects.get(source);
            if (typeof ref === "object" && ref.anchor && (identity.isScalar(ref.node) || identity.isCollection(ref.node))) {
              ref.node.anchor = ref.anchor;
            } else {
              const error = new Error("Failed to resolve repeated object (this should not happen)");
              error.source = source;
              throw error;
            }
          }
        },
        sourceObjects
      };
    }
    exports.anchorIsValid = anchorIsValid;
    exports.anchorNames = anchorNames;
    exports.createNodeAnchors = createNodeAnchors;
    exports.findNewAnchor = findNewAnchor;
  }
});

// ../node_modules/yaml/dist/doc/applyReviver.js
var require_applyReviver = __commonJS({
  "../node_modules/yaml/dist/doc/applyReviver.js"(exports) {
    "use strict";
    function applyReviver(reviver, obj, key, val) {
      if (val && typeof val === "object") {
        if (Array.isArray(val)) {
          for (let i = 0, len = val.length; i < len; ++i) {
            const v0 = val[i];
            const v1 = applyReviver(reviver, val, String(i), v0);
            if (v1 === void 0)
              delete val[i];
            else if (v1 !== v0)
              val[i] = v1;
          }
        } else if (val instanceof Map) {
          for (const k of Array.from(val.keys())) {
            const v0 = val.get(k);
            const v1 = applyReviver(reviver, val, k, v0);
            if (v1 === void 0)
              val.delete(k);
            else if (v1 !== v0)
              val.set(k, v1);
          }
        } else if (val instanceof Set) {
          for (const v0 of Array.from(val)) {
            const v1 = applyReviver(reviver, val, v0, v0);
            if (v1 === void 0)
              val.delete(v0);
            else if (v1 !== v0) {
              val.delete(v0);
              val.add(v1);
            }
          }
        } else {
          for (const [k, v0] of Object.entries(val)) {
            const v1 = applyReviver(reviver, val, k, v0);
            if (v1 === void 0)
              delete val[k];
            else if (v1 !== v0)
              val[k] = v1;
          }
        }
      }
      return reviver.call(obj, key, val);
    }
    exports.applyReviver = applyReviver;
  }
});

// ../node_modules/yaml/dist/nodes/toJS.js
var require_toJS = __commonJS({
  "../node_modules/yaml/dist/nodes/toJS.js"(exports) {
    "use strict";
    var identity = require_identity();
    function toJS(value, arg, ctx) {
      if (Array.isArray(value))
        return value.map((v, i) => toJS(v, String(i), ctx));
      if (value && typeof value.toJSON === "function") {
        if (!ctx || !identity.hasAnchor(value))
          return value.toJSON(arg, ctx);
        const data = { aliasCount: 0, count: 1, res: void 0 };
        ctx.anchors.set(value, data);
        ctx.onCreate = (res2) => {
          data.res = res2;
          delete ctx.onCreate;
        };
        const res = value.toJSON(arg, ctx);
        if (ctx.onCreate)
          ctx.onCreate(res);
        return res;
      }
      if (typeof value === "bigint" && !ctx?.keep)
        return Number(value);
      return value;
    }
    exports.toJS = toJS;
  }
});

// ../node_modules/yaml/dist/nodes/Node.js
var require_Node = __commonJS({
  "../node_modules/yaml/dist/nodes/Node.js"(exports) {
    "use strict";
    var applyReviver = require_applyReviver();
    var identity = require_identity();
    var toJS = require_toJS();
    var NodeBase = class {
      constructor(type) {
        Object.defineProperty(this, identity.NODE_TYPE, { value: type });
      }
      /** Create a copy of this node.  */
      clone() {
        const copy = Object.create(Object.getPrototypeOf(this), Object.getOwnPropertyDescriptors(this));
        if (this.range)
          copy.range = this.range.slice();
        return copy;
      }
      /** A plain JavaScript representation of this node. */
      toJS(doc, { mapAsMap, maxAliasCount, onAnchor, reviver } = {}) {
        if (!identity.isDocument(doc))
          throw new TypeError("A document argument is required");
        const ctx = {
          anchors: /* @__PURE__ */ new Map(),
          doc,
          keep: true,
          mapAsMap: mapAsMap === true,
          mapKeyWarned: false,
          maxAliasCount: typeof maxAliasCount === "number" ? maxAliasCount : 100
        };
        const res = toJS.toJS(this, "", ctx);
        if (typeof onAnchor === "function")
          for (const { count, res: res2 } of ctx.anchors.values())
            onAnchor(res2, count);
        return typeof reviver === "function" ? applyReviver.applyReviver(reviver, { "": res }, "", res) : res;
      }
    };
    exports.NodeBase = NodeBase;
  }
});

// ../node_modules/yaml/dist/nodes/Alias.js
var require_Alias = __commonJS({
  "../node_modules/yaml/dist/nodes/Alias.js"(exports) {
    "use strict";
    var anchors = require_anchors();
    var visit = require_visit();
    var identity = require_identity();
    var Node = require_Node();
    var toJS = require_toJS();
    var Alias = class extends Node.NodeBase {
      constructor(source) {
        super(identity.ALIAS);
        this.source = source;
        Object.defineProperty(this, "tag", {
          set() {
            throw new Error("Alias nodes cannot have tags");
          }
        });
      }
      /**
       * Resolve the value of this alias within `doc`, finding the last
       * instance of the `source` anchor before this node.
       */
      resolve(doc, ctx) {
        if (ctx?.maxAliasCount === 0)
          throw new ReferenceError("Alias resolution is disabled");
        let nodes;
        if (ctx?.aliasResolveCache) {
          nodes = ctx.aliasResolveCache;
        } else {
          nodes = [];
          visit.visit(doc, {
            Node: (_key, node) => {
              if (identity.isAlias(node) || identity.hasAnchor(node))
                nodes.push(node);
            }
          });
          if (ctx)
            ctx.aliasResolveCache = nodes;
        }
        let found = void 0;
        for (const node of nodes) {
          if (node === this)
            break;
          if (node.anchor === this.source)
            found = node;
        }
        if (found && ctx) {
          const { anchors: anchors2, doc: doc2, maxAliasCount } = ctx;
          let data = anchors2.get(found);
          if (!data) {
            toJS.toJS(found, null, ctx);
            data = anchors2.get(found);
          }
          if (data?.res === void 0) {
            const msg = "This should not happen: Alias anchor was not resolved?";
            throw new ReferenceError(msg);
          }
          if (maxAliasCount >= 0) {
            data.count += 1;
            if (data.aliasCount === 0)
              data.aliasCount = getAliasCount(doc2, found, anchors2);
            if (data.count * data.aliasCount > maxAliasCount) {
              const msg = "Excessive alias count indicates a resource exhaustion attack";
              throw new ReferenceError(msg);
            }
          }
        }
        return found;
      }
      toJSON(_arg, ctx) {
        if (!ctx)
          return { source: this.source };
        const source = this.resolve(ctx.doc, ctx);
        if (!source) {
          const msg = `Unresolved alias (the anchor must be set before the alias): ${this.source}`;
          throw new ReferenceError(msg);
        }
        return ctx.anchors.get(source).res;
      }
      toString(ctx, _onComment, _onChompKeep) {
        const src = `*${this.source}`;
        if (ctx) {
          anchors.anchorIsValid(this.source);
          if (ctx.options.verifyAliasOrder && !ctx.anchors.has(this.source)) {
            const msg = `Unresolved alias (the anchor must be set before the alias): ${this.source}`;
            throw new Error(msg);
          }
          if (ctx.implicitKey)
            return `${src} `;
        }
        return src;
      }
    };
    function getAliasCount(doc, node, anchors2) {
      if (identity.isAlias(node)) {
        const source = node.resolve(doc);
        const anchor = anchors2 && source && anchors2.get(source);
        return anchor ? anchor.count * anchor.aliasCount : 0;
      } else if (identity.isCollection(node)) {
        let count = 0;
        for (const item of node.items) {
          const c = getAliasCount(doc, item, anchors2);
          if (c > count)
            count = c;
        }
        return count;
      } else if (identity.isPair(node)) {
        const kc = getAliasCount(doc, node.key, anchors2);
        const vc = getAliasCount(doc, node.value, anchors2);
        return Math.max(kc, vc);
      }
      return 1;
    }
    exports.Alias = Alias;
  }
});

// ../node_modules/yaml/dist/nodes/Scalar.js
var require_Scalar = __commonJS({
  "../node_modules/yaml/dist/nodes/Scalar.js"(exports) {
    "use strict";
    var identity = require_identity();
    var Node = require_Node();
    var toJS = require_toJS();
    var isScalarValue = (value) => !value || typeof value !== "function" && typeof value !== "object";
    var Scalar = class extends Node.NodeBase {
      constructor(value) {
        super(identity.SCALAR);
        this.value = value;
      }
      toJSON(arg, ctx) {
        return ctx?.keep ? this.value : toJS.toJS(this.value, arg, ctx);
      }
      toString() {
        return String(this.value);
      }
    };
    Scalar.BLOCK_FOLDED = "BLOCK_FOLDED";
    Scalar.BLOCK_LITERAL = "BLOCK_LITERAL";
    Scalar.PLAIN = "PLAIN";
    Scalar.QUOTE_DOUBLE = "QUOTE_DOUBLE";
    Scalar.QUOTE_SINGLE = "QUOTE_SINGLE";
    exports.Scalar = Scalar;
    exports.isScalarValue = isScalarValue;
  }
});

// ../node_modules/yaml/dist/doc/createNode.js
var require_createNode = __commonJS({
  "../node_modules/yaml/dist/doc/createNode.js"(exports) {
    "use strict";
    var Alias = require_Alias();
    var identity = require_identity();
    var Scalar = require_Scalar();
    var defaultTagPrefix = "tag:yaml.org,2002:";
    function findTagObject(value, tagName, tags) {
      if (tagName) {
        const match2 = tags.filter((t) => t.tag === tagName);
        const tagObj = match2.find((t) => !t.format) ?? match2[0];
        if (!tagObj)
          throw new Error(`Tag ${tagName} not found`);
        return tagObj;
      }
      return tags.find((t) => t.identify?.(value) && !t.format);
    }
    function createNode(value, tagName, ctx) {
      if (identity.isDocument(value))
        value = value.contents;
      if (identity.isNode(value))
        return value;
      if (identity.isPair(value)) {
        const map = ctx.schema[identity.MAP].createNode?.(ctx.schema, null, ctx);
        map.items.push(value);
        return map;
      }
      if (value instanceof String || value instanceof Number || value instanceof Boolean || typeof BigInt !== "undefined" && value instanceof BigInt) {
        value = value.valueOf();
      }
      const { aliasDuplicateObjects, onAnchor, onTagObj, schema, sourceObjects } = ctx;
      let ref = void 0;
      if (aliasDuplicateObjects && value && typeof value === "object") {
        ref = sourceObjects.get(value);
        if (ref) {
          ref.anchor ?? (ref.anchor = onAnchor(value));
          return new Alias.Alias(ref.anchor);
        } else {
          ref = { anchor: null, node: null };
          sourceObjects.set(value, ref);
        }
      }
      if (tagName?.startsWith("!!"))
        tagName = defaultTagPrefix + tagName.slice(2);
      let tagObj = findTagObject(value, tagName, schema.tags);
      if (!tagObj) {
        if (value && typeof value.toJSON === "function") {
          value = value.toJSON();
        }
        if (!value || typeof value !== "object") {
          const node2 = new Scalar.Scalar(value);
          if (ref)
            ref.node = node2;
          return node2;
        }
        tagObj = value instanceof Map ? schema[identity.MAP] : Symbol.iterator in Object(value) ? schema[identity.SEQ] : schema[identity.MAP];
      }
      if (onTagObj) {
        onTagObj(tagObj);
        delete ctx.onTagObj;
      }
      const node = tagObj?.createNode ? tagObj.createNode(ctx.schema, value, ctx) : typeof tagObj?.nodeClass?.from === "function" ? tagObj.nodeClass.from(ctx.schema, value, ctx) : new Scalar.Scalar(value);
      if (tagName)
        node.tag = tagName;
      else if (!tagObj.default)
        node.tag = tagObj.tag;
      if (ref)
        ref.node = node;
      return node;
    }
    exports.createNode = createNode;
  }
});

// ../node_modules/yaml/dist/nodes/Collection.js
var require_Collection = __commonJS({
  "../node_modules/yaml/dist/nodes/Collection.js"(exports) {
    "use strict";
    var createNode = require_createNode();
    var identity = require_identity();
    var Node = require_Node();
    function collectionFromPath(schema, path2, value) {
      let v = value;
      for (let i = path2.length - 1; i >= 0; --i) {
        const k = path2[i];
        if (typeof k === "number" && Number.isInteger(k) && k >= 0) {
          const a = [];
          a[k] = v;
          v = a;
        } else {
          v = /* @__PURE__ */ new Map([[k, v]]);
        }
      }
      return createNode.createNode(v, void 0, {
        aliasDuplicateObjects: false,
        keepUndefined: false,
        onAnchor: () => {
          throw new Error("This should not happen, please report a bug.");
        },
        schema,
        sourceObjects: /* @__PURE__ */ new Map()
      });
    }
    var isEmptyPath = (path2) => path2 == null || typeof path2 === "object" && !!path2[Symbol.iterator]().next().done;
    var Collection = class extends Node.NodeBase {
      constructor(type, schema) {
        super(type);
        Object.defineProperty(this, "schema", {
          value: schema,
          configurable: true,
          enumerable: false,
          writable: true
        });
      }
      /**
       * Create a copy of this collection.
       *
       * @param schema - If defined, overwrites the original's schema
       */
      clone(schema) {
        const copy = Object.create(Object.getPrototypeOf(this), Object.getOwnPropertyDescriptors(this));
        if (schema)
          copy.schema = schema;
        copy.items = copy.items.map((it) => identity.isNode(it) || identity.isPair(it) ? it.clone(schema) : it);
        if (this.range)
          copy.range = this.range.slice();
        return copy;
      }
      /**
       * Adds a value to the collection. For `!!map` and `!!omap` the value must
       * be a Pair instance or a `{ key, value }` object, which may not have a key
       * that already exists in the map.
       */
      addIn(path2, value) {
        if (isEmptyPath(path2))
          this.add(value);
        else {
          const [key, ...rest] = path2;
          const node = this.get(key, true);
          if (identity.isCollection(node))
            node.addIn(rest, value);
          else if (node === void 0 && this.schema)
            this.set(key, collectionFromPath(this.schema, rest, value));
          else
            throw new Error(`Expected YAML collection at ${key}. Remaining path: ${rest}`);
        }
      }
      /**
       * Removes a value from the collection.
       * @returns `true` if the item was found and removed.
       */
      deleteIn(path2) {
        const [key, ...rest] = path2;
        if (rest.length === 0)
          return this.delete(key);
        const node = this.get(key, true);
        if (identity.isCollection(node))
          return node.deleteIn(rest);
        else
          throw new Error(`Expected YAML collection at ${key}. Remaining path: ${rest}`);
      }
      /**
       * Returns item at `key`, or `undefined` if not found. By default unwraps
       * scalar values from their surrounding node; to disable set `keepScalar` to
       * `true` (collections are always returned intact).
       */
      getIn(path2, keepScalar) {
        const [key, ...rest] = path2;
        const node = this.get(key, true);
        if (rest.length === 0)
          return !keepScalar && identity.isScalar(node) ? node.value : node;
        else
          return identity.isCollection(node) ? node.getIn(rest, keepScalar) : void 0;
      }
      hasAllNullValues(allowScalar) {
        return this.items.every((node) => {
          if (!identity.isPair(node))
            return false;
          const n = node.value;
          return n == null || allowScalar && identity.isScalar(n) && n.value == null && !n.commentBefore && !n.comment && !n.tag;
        });
      }
      /**
       * Checks if the collection includes a value with the key `key`.
       */
      hasIn(path2) {
        const [key, ...rest] = path2;
        if (rest.length === 0)
          return this.has(key);
        const node = this.get(key, true);
        return identity.isCollection(node) ? node.hasIn(rest) : false;
      }
      /**
       * Sets a value in this collection. For `!!set`, `value` needs to be a
       * boolean to add/remove the item from the set.
       */
      setIn(path2, value) {
        const [key, ...rest] = path2;
        if (rest.length === 0) {
          this.set(key, value);
        } else {
          const node = this.get(key, true);
          if (identity.isCollection(node))
            node.setIn(rest, value);
          else if (node === void 0 && this.schema)
            this.set(key, collectionFromPath(this.schema, rest, value));
          else
            throw new Error(`Expected YAML collection at ${key}. Remaining path: ${rest}`);
        }
      }
    };
    exports.Collection = Collection;
    exports.collectionFromPath = collectionFromPath;
    exports.isEmptyPath = isEmptyPath;
  }
});

// ../node_modules/yaml/dist/stringify/stringifyComment.js
var require_stringifyComment = __commonJS({
  "../node_modules/yaml/dist/stringify/stringifyComment.js"(exports) {
    "use strict";
    var stringifyComment = (str) => str.replace(/^(?!$)(?: $)?/gm, "#");
    function indentComment(comment, indent) {
      if (/^\n+$/.test(comment))
        return comment.substring(1);
      return indent ? comment.replace(/^(?! *$)/gm, indent) : comment;
    }
    var lineComment = (str, indent, comment) => str.endsWith("\n") ? indentComment(comment, indent) : comment.includes("\n") ? "\n" + indentComment(comment, indent) : (str.endsWith(" ") ? "" : " ") + comment;
    exports.indentComment = indentComment;
    exports.lineComment = lineComment;
    exports.stringifyComment = stringifyComment;
  }
});

// ../node_modules/yaml/dist/stringify/foldFlowLines.js
var require_foldFlowLines = __commonJS({
  "../node_modules/yaml/dist/stringify/foldFlowLines.js"(exports) {
    "use strict";
    var FOLD_FLOW = "flow";
    var FOLD_BLOCK = "block";
    var FOLD_QUOTED = "quoted";
    function foldFlowLines(text, indent, mode = "flow", { indentAtStart, lineWidth = 80, minContentWidth = 20, onFold, onOverflow } = {}) {
      if (!lineWidth || lineWidth < 0)
        return text;
      if (lineWidth < minContentWidth)
        minContentWidth = 0;
      const endStep = Math.max(1 + minContentWidth, 1 + lineWidth - indent.length);
      if (text.length <= endStep)
        return text;
      const folds = [];
      const escapedFolds = {};
      let end = lineWidth - indent.length;
      if (typeof indentAtStart === "number") {
        if (indentAtStart > lineWidth - Math.max(2, minContentWidth))
          folds.push(0);
        else
          end = lineWidth - indentAtStart;
      }
      let split = void 0;
      let prev = void 0;
      let overflow = false;
      let i = -1;
      let escStart = -1;
      let escEnd = -1;
      if (mode === FOLD_BLOCK) {
        i = consumeMoreIndentedLines(text, i, indent.length);
        if (i !== -1)
          end = i + endStep;
      }
      for (let ch; ch = text[i += 1]; ) {
        if (mode === FOLD_QUOTED && ch === "\\") {
          escStart = i;
          switch (text[i + 1]) {
            case "x":
              i += 3;
              break;
            case "u":
              i += 5;
              break;
            case "U":
              i += 9;
              break;
            default:
              i += 1;
          }
          escEnd = i;
        }
        if (ch === "\n") {
          if (mode === FOLD_BLOCK)
            i = consumeMoreIndentedLines(text, i, indent.length);
          end = i + indent.length + endStep;
          split = void 0;
        } else {
          if (ch === " " && prev && prev !== " " && prev !== "\n" && prev !== "	") {
            const next = text[i + 1];
            if (next && next !== " " && next !== "\n" && next !== "	")
              split = i;
          }
          if (i >= end) {
            if (split) {
              folds.push(split);
              end = split + endStep;
              split = void 0;
            } else if (mode === FOLD_QUOTED) {
              while (prev === " " || prev === "	") {
                prev = ch;
                ch = text[i += 1];
                overflow = true;
              }
              const j = i > escEnd + 1 ? i - 2 : escStart - 1;
              if (escapedFolds[j])
                return text;
              folds.push(j);
              escapedFolds[j] = true;
              end = j + endStep;
              split = void 0;
            } else {
              overflow = true;
            }
          }
        }
        prev = ch;
      }
      if (overflow && onOverflow)
        onOverflow();
      if (folds.length === 0)
        return text;
      if (onFold)
        onFold();
      let res = text.slice(0, folds[0]);
      for (let i2 = 0; i2 < folds.length; ++i2) {
        const fold = folds[i2];
        const end2 = folds[i2 + 1] || text.length;
        if (fold === 0)
          res = `
${indent}${text.slice(0, end2)}`;
        else {
          if (mode === FOLD_QUOTED && escapedFolds[fold])
            res += `${text[fold]}\\`;
          res += `
${indent}${text.slice(fold + 1, end2)}`;
        }
      }
      return res;
    }
    function consumeMoreIndentedLines(text, i, indent) {
      let end = i;
      let start = i + 1;
      let ch = text[start];
      while (ch === " " || ch === "	") {
        if (i < start + indent) {
          ch = text[++i];
        } else {
          do {
            ch = text[++i];
          } while (ch && ch !== "\n");
          end = i;
          start = i + 1;
          ch = text[start];
        }
      }
      return end;
    }
    exports.FOLD_BLOCK = FOLD_BLOCK;
    exports.FOLD_FLOW = FOLD_FLOW;
    exports.FOLD_QUOTED = FOLD_QUOTED;
    exports.foldFlowLines = foldFlowLines;
  }
});

// ../node_modules/yaml/dist/stringify/stringifyString.js
var require_stringifyString = __commonJS({
  "../node_modules/yaml/dist/stringify/stringifyString.js"(exports) {
    "use strict";
    var Scalar = require_Scalar();
    var foldFlowLines = require_foldFlowLines();
    var getFoldOptions = (ctx, isBlock) => ({
      indentAtStart: isBlock ? ctx.indent.length : ctx.indentAtStart,
      lineWidth: ctx.options.lineWidth,
      minContentWidth: ctx.options.minContentWidth
    });
    var containsDocumentMarker = (str) => /^(%|---|\.\.\.)/m.test(str);
    function lineLengthOverLimit(str, lineWidth, indentLength) {
      if (!lineWidth || lineWidth < 0)
        return false;
      const limit = lineWidth - indentLength;
      const strLen = str.length;
      if (strLen <= limit)
        return false;
      for (let i = 0, start = 0; i < strLen; ++i) {
        if (str[i] === "\n") {
          if (i - start > limit)
            return true;
          start = i + 1;
          if (strLen - start <= limit)
            return false;
        }
      }
      return true;
    }
    function doubleQuotedString(value, ctx) {
      const json = JSON.stringify(value);
      if (ctx.options.doubleQuotedAsJSON)
        return json;
      const { implicitKey } = ctx;
      const minMultiLineLength = ctx.options.doubleQuotedMinMultiLineLength;
      const indent = ctx.indent || (containsDocumentMarker(value) ? "  " : "");
      let str = "";
      let start = 0;
      for (let i = 0, ch = json[i]; ch; ch = json[++i]) {
        if (ch === " " && json[i + 1] === "\\" && json[i + 2] === "n") {
          str += json.slice(start, i) + "\\ ";
          i += 1;
          start = i;
          ch = "\\";
        }
        if (ch === "\\")
          switch (json[i + 1]) {
            case "u":
              {
                str += json.slice(start, i);
                const code = json.substr(i + 2, 4);
                switch (code) {
                  case "0000":
                    str += "\\0";
                    break;
                  case "0007":
                    str += "\\a";
                    break;
                  case "000b":
                    str += "\\v";
                    break;
                  case "001b":
                    str += "\\e";
                    break;
                  case "0085":
                    str += "\\N";
                    break;
                  case "00a0":
                    str += "\\_";
                    break;
                  case "2028":
                    str += "\\L";
                    break;
                  case "2029":
                    str += "\\P";
                    break;
                  default:
                    if (code.substr(0, 2) === "00")
                      str += "\\x" + code.substr(2);
                    else
                      str += json.substr(i, 6);
                }
                i += 5;
                start = i + 1;
              }
              break;
            case "n":
              if (implicitKey || json[i + 2] === '"' || json.length < minMultiLineLength) {
                i += 1;
              } else {
                str += json.slice(start, i) + "\n\n";
                while (json[i + 2] === "\\" && json[i + 3] === "n" && json[i + 4] !== '"') {
                  str += "\n";
                  i += 2;
                }
                str += indent;
                if (json[i + 2] === " ")
                  str += "\\";
                i += 1;
                start = i + 1;
              }
              break;
            default:
              i += 1;
          }
      }
      str = start ? str + json.slice(start) : json;
      return implicitKey ? str : foldFlowLines.foldFlowLines(str, indent, foldFlowLines.FOLD_QUOTED, getFoldOptions(ctx, false));
    }
    function singleQuotedString(value, ctx) {
      if (ctx.options.singleQuote === false || ctx.implicitKey && value.includes("\n") || /[ \t]\n|\n[ \t]/.test(value))
        return doubleQuotedString(value, ctx);
      const indent = ctx.indent || (containsDocumentMarker(value) ? "  " : "");
      const res = "'" + value.replace(/'/g, "''").replace(/\n+/g, `$&
${indent}`) + "'";
      return ctx.implicitKey ? res : foldFlowLines.foldFlowLines(res, indent, foldFlowLines.FOLD_FLOW, getFoldOptions(ctx, false));
    }
    function quotedString(value, ctx) {
      const { singleQuote } = ctx.options;
      let qs;
      if (singleQuote === false)
        qs = doubleQuotedString;
      else {
        const hasDouble = value.includes('"');
        const hasSingle = value.includes("'");
        if (hasDouble && !hasSingle)
          qs = singleQuotedString;
        else if (hasSingle && !hasDouble)
          qs = doubleQuotedString;
        else
          qs = singleQuote ? singleQuotedString : doubleQuotedString;
      }
      return qs(value, ctx);
    }
    var blockEndNewlines;
    try {
      blockEndNewlines = new RegExp("(^|(?<!\n))\n+(?!\n|$)", "g");
    } catch {
      blockEndNewlines = /\n+(?!\n|$)/g;
    }
    function blockString({ comment, type, value }, ctx, onComment, onChompKeep) {
      const { blockQuote, commentString, lineWidth } = ctx.options;
      if (!blockQuote || /\n[\t ]+$/.test(value)) {
        return quotedString(value, ctx);
      }
      const indent = ctx.indent || (ctx.forceBlockIndent || containsDocumentMarker(value) ? "  " : "");
      const literal2 = blockQuote === "literal" ? true : blockQuote === "folded" || type === Scalar.Scalar.BLOCK_FOLDED ? false : type === Scalar.Scalar.BLOCK_LITERAL ? true : !lineLengthOverLimit(value, lineWidth, indent.length);
      if (!value)
        return literal2 ? "|\n" : ">\n";
      let chomp;
      let endStart;
      for (endStart = value.length; endStart > 0; --endStart) {
        const ch = value[endStart - 1];
        if (ch !== "\n" && ch !== "	" && ch !== " ")
          break;
      }
      let end = value.substring(endStart);
      const endNlPos = end.indexOf("\n");
      if (endNlPos === -1) {
        chomp = "-";
      } else if (value === end || endNlPos !== end.length - 1) {
        chomp = "+";
        if (onChompKeep)
          onChompKeep();
      } else {
        chomp = "";
      }
      if (end) {
        value = value.slice(0, -end.length);
        if (end[end.length - 1] === "\n")
          end = end.slice(0, -1);
        end = end.replace(blockEndNewlines, `$&${indent}`);
      }
      let startWithSpace = false;
      let startEnd;
      let startNlPos = -1;
      for (startEnd = 0; startEnd < value.length; ++startEnd) {
        const ch = value[startEnd];
        if (ch === " ")
          startWithSpace = true;
        else if (ch === "\n")
          startNlPos = startEnd;
        else
          break;
      }
      let start = value.substring(0, startNlPos < startEnd ? startNlPos + 1 : startEnd);
      if (start) {
        value = value.substring(start.length);
        start = start.replace(/\n+/g, `$&${indent}`);
      }
      const indentSize = indent ? "2" : "1";
      let header = (startWithSpace ? indentSize : "") + chomp;
      if (comment) {
        header += " " + commentString(comment.replace(/ ?[\r\n]+/g, " "));
        if (onComment)
          onComment();
      }
      if (!literal2) {
        const foldedValue = value.replace(/\n+/g, "\n$&").replace(/(?:^|\n)([\t ].*)(?:([\n\t ]*)\n(?![\n\t ]))?/g, "$1$2").replace(/\n+/g, `$&${indent}`);
        let literalFallback = false;
        const foldOptions = getFoldOptions(ctx, true);
        if (blockQuote !== "folded" && type !== Scalar.Scalar.BLOCK_FOLDED) {
          foldOptions.onOverflow = () => {
            literalFallback = true;
          };
        }
        const body = foldFlowLines.foldFlowLines(`${start}${foldedValue}${end}`, indent, foldFlowLines.FOLD_BLOCK, foldOptions);
        if (!literalFallback)
          return `>${header}
${indent}${body}`;
      }
      value = value.replace(/\n+/g, `$&${indent}`);
      return `|${header}
${indent}${start}${value}${end}`;
    }
    function plainString(item, ctx, onComment, onChompKeep) {
      const { type, value } = item;
      const { actualString, implicitKey, indent, indentStep, inFlow } = ctx;
      if (implicitKey && value.includes("\n") || inFlow && /[[\]{},]/.test(value)) {
        return quotedString(value, ctx);
      }
      if (/^[\n\t ,[\]{}#&*!|>'"%@`]|^[?-]$|^[?-][ \t]|[\n:][ \t]|[ \t]\n|[\n\t ]#|[\n\t :]$/.test(value)) {
        return implicitKey || inFlow || !value.includes("\n") ? quotedString(value, ctx) : blockString(item, ctx, onComment, onChompKeep);
      }
      if (!implicitKey && !inFlow && type !== Scalar.Scalar.PLAIN && value.includes("\n")) {
        return blockString(item, ctx, onComment, onChompKeep);
      }
      if (containsDocumentMarker(value)) {
        if (indent === "") {
          ctx.forceBlockIndent = true;
          return blockString(item, ctx, onComment, onChompKeep);
        } else if (implicitKey && indent === indentStep) {
          return quotedString(value, ctx);
        }
      }
      const str = value.replace(/\n+/g, `$&
${indent}`);
      if (actualString) {
        const test = (tag) => tag.default && tag.tag !== "tag:yaml.org,2002:str" && tag.test?.test(str);
        const { compat, tags } = ctx.doc.schema;
        if (tags.some(test) || compat?.some(test))
          return quotedString(value, ctx);
      }
      return implicitKey ? str : foldFlowLines.foldFlowLines(str, indent, foldFlowLines.FOLD_FLOW, getFoldOptions(ctx, false));
    }
    function stringifyString(item, ctx, onComment, onChompKeep) {
      const { implicitKey, inFlow } = ctx;
      const ss = typeof item.value === "string" ? item : Object.assign({}, item, { value: String(item.value) });
      let { type } = item;
      if (type !== Scalar.Scalar.QUOTE_DOUBLE) {
        if (/[\x00-\x08\x0b-\x1f\x7f-\x9f\u{D800}-\u{DFFF}]/u.test(ss.value))
          type = Scalar.Scalar.QUOTE_DOUBLE;
      }
      const _stringify = (_type) => {
        switch (_type) {
          case Scalar.Scalar.BLOCK_FOLDED:
          case Scalar.Scalar.BLOCK_LITERAL:
            return implicitKey || inFlow ? quotedString(ss.value, ctx) : blockString(ss, ctx, onComment, onChompKeep);
          case Scalar.Scalar.QUOTE_DOUBLE:
            return doubleQuotedString(ss.value, ctx);
          case Scalar.Scalar.QUOTE_SINGLE:
            return singleQuotedString(ss.value, ctx);
          case Scalar.Scalar.PLAIN:
            return plainString(ss, ctx, onComment, onChompKeep);
          default:
            return null;
        }
      };
      let res = _stringify(type);
      if (res === null) {
        const { defaultKeyType, defaultStringType } = ctx.options;
        const t = implicitKey && defaultKeyType || defaultStringType;
        res = _stringify(t);
        if (res === null)
          throw new Error(`Unsupported default string type ${t}`);
      }
      return res;
    }
    exports.stringifyString = stringifyString;
  }
});

// ../node_modules/yaml/dist/stringify/stringify.js
var require_stringify = __commonJS({
  "../node_modules/yaml/dist/stringify/stringify.js"(exports) {
    "use strict";
    var anchors = require_anchors();
    var identity = require_identity();
    var stringifyComment = require_stringifyComment();
    var stringifyString = require_stringifyString();
    function createStringifyContext(doc, options) {
      const opt = Object.assign({
        blockQuote: true,
        commentString: stringifyComment.stringifyComment,
        defaultKeyType: null,
        defaultStringType: "PLAIN",
        directives: null,
        doubleQuotedAsJSON: false,
        doubleQuotedMinMultiLineLength: 40,
        falseStr: "false",
        flowCollectionPadding: true,
        indentSeq: true,
        lineWidth: 80,
        minContentWidth: 20,
        nullStr: "null",
        simpleKeys: false,
        singleQuote: null,
        trailingComma: false,
        trueStr: "true",
        verifyAliasOrder: true
      }, doc.schema.toStringOptions, options);
      let inFlow;
      switch (opt.collectionStyle) {
        case "block":
          inFlow = false;
          break;
        case "flow":
          inFlow = true;
          break;
        default:
          inFlow = null;
      }
      return {
        anchors: /* @__PURE__ */ new Set(),
        doc,
        flowCollectionPadding: opt.flowCollectionPadding ? " " : "",
        indent: "",
        indentStep: typeof opt.indent === "number" ? " ".repeat(opt.indent) : "  ",
        inFlow,
        options: opt
      };
    }
    function getTagObject(tags, item) {
      if (item.tag) {
        const match2 = tags.filter((t) => t.tag === item.tag);
        if (match2.length > 0)
          return match2.find((t) => t.format === item.format) ?? match2[0];
      }
      let tagObj = void 0;
      let obj;
      if (identity.isScalar(item)) {
        obj = item.value;
        let match2 = tags.filter((t) => t.identify?.(obj));
        if (match2.length > 1) {
          const testMatch = match2.filter((t) => t.test);
          if (testMatch.length > 0)
            match2 = testMatch;
        }
        tagObj = match2.find((t) => t.format === item.format) ?? match2.find((t) => !t.format);
      } else {
        obj = item;
        tagObj = tags.find((t) => t.nodeClass && obj instanceof t.nodeClass);
      }
      if (!tagObj) {
        const name = obj?.constructor?.name ?? (obj === null ? "null" : typeof obj);
        throw new Error(`Tag not resolved for ${name} value`);
      }
      return tagObj;
    }
    function stringifyProps(node, tagObj, { anchors: anchors$1, doc }) {
      if (!doc.directives)
        return "";
      const props = [];
      const anchor = (identity.isScalar(node) || identity.isCollection(node)) && node.anchor;
      if (anchor && anchors.anchorIsValid(anchor)) {
        anchors$1.add(anchor);
        props.push(`&${anchor}`);
      }
      const tag = node.tag ?? (tagObj.default ? null : tagObj.tag);
      if (tag)
        props.push(doc.directives.tagString(tag));
      return props.join(" ");
    }
    function stringify(item, ctx, onComment, onChompKeep) {
      if (identity.isPair(item))
        return item.toString(ctx, onComment, onChompKeep);
      if (identity.isAlias(item)) {
        if (ctx.doc.directives)
          return item.toString(ctx);
        if (ctx.resolvedAliases?.has(item)) {
          throw new TypeError(`Cannot stringify circular structure without alias nodes`);
        } else {
          if (ctx.resolvedAliases)
            ctx.resolvedAliases.add(item);
          else
            ctx.resolvedAliases = /* @__PURE__ */ new Set([item]);
          item = item.resolve(ctx.doc);
        }
      }
      let tagObj = void 0;
      const node = identity.isNode(item) ? item : ctx.doc.createNode(item, { onTagObj: (o) => tagObj = o });
      tagObj ?? (tagObj = getTagObject(ctx.doc.schema.tags, node));
      const props = stringifyProps(node, tagObj, ctx);
      if (props.length > 0)
        ctx.indentAtStart = (ctx.indentAtStart ?? 0) + props.length + 1;
      const str = typeof tagObj.stringify === "function" ? tagObj.stringify(node, ctx, onComment, onChompKeep) : identity.isScalar(node) ? stringifyString.stringifyString(node, ctx, onComment, onChompKeep) : node.toString(ctx, onComment, onChompKeep);
      if (!props)
        return str;
      return identity.isScalar(node) || str[0] === "{" || str[0] === "[" ? `${props} ${str}` : `${props}
${ctx.indent}${str}`;
    }
    exports.createStringifyContext = createStringifyContext;
    exports.stringify = stringify;
  }
});

// ../node_modules/yaml/dist/stringify/stringifyPair.js
var require_stringifyPair = __commonJS({
  "../node_modules/yaml/dist/stringify/stringifyPair.js"(exports) {
    "use strict";
    var identity = require_identity();
    var Scalar = require_Scalar();
    var stringify = require_stringify();
    var stringifyComment = require_stringifyComment();
    function stringifyPair({ key, value }, ctx, onComment, onChompKeep) {
      const { allNullValues, doc, indent, indentStep, options: { commentString, indentSeq, simpleKeys } } = ctx;
      let keyComment = identity.isNode(key) && key.comment || null;
      if (simpleKeys) {
        if (keyComment) {
          throw new Error("With simple keys, key nodes cannot have comments");
        }
        if (identity.isCollection(key) || !identity.isNode(key) && typeof key === "object") {
          const msg = "With simple keys, collection cannot be used as a key value";
          throw new Error(msg);
        }
      }
      let explicitKey = !simpleKeys && (!key || keyComment && value == null && !ctx.inFlow || identity.isCollection(key) || (identity.isScalar(key) ? key.type === Scalar.Scalar.BLOCK_FOLDED || key.type === Scalar.Scalar.BLOCK_LITERAL : typeof key === "object"));
      ctx = Object.assign({}, ctx, {
        allNullValues: false,
        implicitKey: !explicitKey && (simpleKeys || !allNullValues),
        indent: indent + indentStep
      });
      let keyCommentDone = false;
      let chompKeep = false;
      let str = stringify.stringify(key, ctx, () => keyCommentDone = true, () => chompKeep = true);
      if (!explicitKey && !ctx.inFlow && str.length > 1024) {
        if (simpleKeys)
          throw new Error("With simple keys, single line scalar must not span more than 1024 characters");
        explicitKey = true;
      }
      if (ctx.inFlow) {
        if (allNullValues || value == null) {
          if (keyCommentDone && onComment)
            onComment();
          return str === "" ? "?" : explicitKey ? `? ${str}` : str;
        }
      } else if (allNullValues && !simpleKeys || value == null && explicitKey) {
        str = `? ${str}`;
        if (keyComment && !keyCommentDone) {
          str += stringifyComment.lineComment(str, ctx.indent, commentString(keyComment));
        } else if (chompKeep && onChompKeep)
          onChompKeep();
        return str;
      }
      if (keyCommentDone)
        keyComment = null;
      if (explicitKey) {
        if (keyComment)
          str += stringifyComment.lineComment(str, ctx.indent, commentString(keyComment));
        str = `? ${str}
${indent}:`;
      } else {
        str = `${str}:`;
        if (keyComment)
          str += stringifyComment.lineComment(str, ctx.indent, commentString(keyComment));
      }
      let vsb, vcb, valueComment;
      if (identity.isNode(value)) {
        vsb = !!value.spaceBefore;
        vcb = value.commentBefore;
        valueComment = value.comment;
      } else {
        vsb = false;
        vcb = null;
        valueComment = null;
        if (value && typeof value === "object")
          value = doc.createNode(value);
      }
      ctx.implicitKey = false;
      if (!explicitKey && !keyComment && identity.isScalar(value))
        ctx.indentAtStart = str.length + 1;
      chompKeep = false;
      if (!indentSeq && indentStep.length >= 2 && !ctx.inFlow && !explicitKey && identity.isSeq(value) && !value.flow && !value.tag && !value.anchor) {
        ctx.indent = ctx.indent.substring(2);
      }
      let valueCommentDone = false;
      const valueStr = stringify.stringify(value, ctx, () => valueCommentDone = true, () => chompKeep = true);
      let ws = " ";
      if (keyComment || vsb || vcb) {
        ws = vsb ? "\n" : "";
        if (vcb) {
          const cs = commentString(vcb);
          ws += `
${stringifyComment.indentComment(cs, ctx.indent)}`;
        }
        if (valueStr === "" && !ctx.inFlow) {
          if (ws === "\n" && valueComment)
            ws = "\n\n";
        } else {
          ws += `
${ctx.indent}`;
        }
      } else if (!explicitKey && identity.isCollection(value)) {
        const vs0 = valueStr[0];
        const nl0 = valueStr.indexOf("\n");
        const hasNewline = nl0 !== -1;
        const flow = ctx.inFlow ?? value.flow ?? value.items.length === 0;
        if (hasNewline || !flow) {
          let hasPropsLine = false;
          if (hasNewline && (vs0 === "&" || vs0 === "!")) {
            let sp0 = valueStr.indexOf(" ");
            if (vs0 === "&" && sp0 !== -1 && sp0 < nl0 && valueStr[sp0 + 1] === "!") {
              sp0 = valueStr.indexOf(" ", sp0 + 1);
            }
            if (sp0 === -1 || nl0 < sp0)
              hasPropsLine = true;
          }
          if (!hasPropsLine)
            ws = `
${ctx.indent}`;
        }
      } else if (valueStr === "" || valueStr[0] === "\n") {
        ws = "";
      }
      str += ws + valueStr;
      if (ctx.inFlow) {
        if (valueCommentDone && onComment)
          onComment();
      } else if (valueComment && !valueCommentDone) {
        str += stringifyComment.lineComment(str, ctx.indent, commentString(valueComment));
      } else if (chompKeep && onChompKeep) {
        onChompKeep();
      }
      return str;
    }
    exports.stringifyPair = stringifyPair;
  }
});

// ../node_modules/yaml/dist/log.js
var require_log = __commonJS({
  "../node_modules/yaml/dist/log.js"(exports) {
    "use strict";
    var node_process = __require("process");
    function debug(logLevel, ...messages) {
      if (logLevel === "debug")
        console.log(...messages);
    }
    function warn(logLevel, warning) {
      if (logLevel === "debug" || logLevel === "warn") {
        if (typeof node_process.emitWarning === "function")
          node_process.emitWarning(warning);
        else
          console.warn(warning);
      }
    }
    exports.debug = debug;
    exports.warn = warn;
  }
});

// ../node_modules/yaml/dist/schema/yaml-1.1/merge.js
var require_merge = __commonJS({
  "../node_modules/yaml/dist/schema/yaml-1.1/merge.js"(exports) {
    "use strict";
    var identity = require_identity();
    var Scalar = require_Scalar();
    var MERGE_KEY = "<<";
    var merge = {
      identify: (value) => value === MERGE_KEY || typeof value === "symbol" && value.description === MERGE_KEY,
      default: "key",
      tag: "tag:yaml.org,2002:merge",
      test: /^<<$/,
      resolve: () => Object.assign(new Scalar.Scalar(Symbol(MERGE_KEY)), {
        addToJSMap: addMergeToJSMap
      }),
      stringify: () => MERGE_KEY
    };
    var isMergeKey = (ctx, key) => (merge.identify(key) || identity.isScalar(key) && (!key.type || key.type === Scalar.Scalar.PLAIN) && merge.identify(key.value)) && ctx?.doc.schema.tags.some((tag) => tag.tag === merge.tag && tag.default);
    function addMergeToJSMap(ctx, map, value) {
      const source = resolveAliasValue(ctx, value);
      if (identity.isSeq(source))
        for (const it of source.items)
          mergeValue(ctx, map, it);
      else if (Array.isArray(source))
        for (const it of source)
          mergeValue(ctx, map, it);
      else
        mergeValue(ctx, map, source);
    }
    function mergeValue(ctx, map, value) {
      const source = resolveAliasValue(ctx, value);
      if (!identity.isMap(source))
        throw new Error("Merge sources must be maps or map aliases");
      const srcMap = source.toJSON(null, ctx, Map);
      for (const [key, value2] of srcMap) {
        if (map instanceof Map) {
          if (!map.has(key))
            map.set(key, value2);
        } else if (map instanceof Set) {
          map.add(key);
        } else if (!Object.prototype.hasOwnProperty.call(map, key)) {
          Object.defineProperty(map, key, {
            value: value2,
            writable: true,
            enumerable: true,
            configurable: true
          });
        }
      }
      return map;
    }
    function resolveAliasValue(ctx, value) {
      return ctx && identity.isAlias(value) ? value.resolve(ctx.doc, ctx) : value;
    }
    exports.addMergeToJSMap = addMergeToJSMap;
    exports.isMergeKey = isMergeKey;
    exports.merge = merge;
  }
});

// ../node_modules/yaml/dist/nodes/addPairToJSMap.js
var require_addPairToJSMap = __commonJS({
  "../node_modules/yaml/dist/nodes/addPairToJSMap.js"(exports) {
    "use strict";
    var log = require_log();
    var merge = require_merge();
    var stringify = require_stringify();
    var identity = require_identity();
    var toJS = require_toJS();
    function addPairToJSMap(ctx, map, { key, value }) {
      if (identity.isNode(key) && key.addToJSMap)
        key.addToJSMap(ctx, map, value);
      else if (merge.isMergeKey(ctx, key))
        merge.addMergeToJSMap(ctx, map, value);
      else {
        const jsKey = toJS.toJS(key, "", ctx);
        if (map instanceof Map) {
          map.set(jsKey, toJS.toJS(value, jsKey, ctx));
        } else if (map instanceof Set) {
          map.add(jsKey);
        } else {
          const stringKey = stringifyKey(key, jsKey, ctx);
          const jsValue = toJS.toJS(value, stringKey, ctx);
          if (stringKey in map)
            Object.defineProperty(map, stringKey, {
              value: jsValue,
              writable: true,
              enumerable: true,
              configurable: true
            });
          else
            map[stringKey] = jsValue;
        }
      }
      return map;
    }
    function stringifyKey(key, jsKey, ctx) {
      if (jsKey === null)
        return "";
      if (typeof jsKey !== "object")
        return String(jsKey);
      if (identity.isNode(key) && ctx?.doc) {
        const strCtx = stringify.createStringifyContext(ctx.doc, {});
        strCtx.anchors = /* @__PURE__ */ new Set();
        for (const node of ctx.anchors.keys())
          strCtx.anchors.add(node.anchor);
        strCtx.inFlow = true;
        strCtx.inStringifyKey = true;
        const strKey = key.toString(strCtx);
        if (!ctx.mapKeyWarned) {
          let jsonStr = JSON.stringify(strKey);
          if (jsonStr.length > 40)
            jsonStr = jsonStr.substring(0, 36) + '..."';
          log.warn(ctx.doc.options.logLevel, `Keys with collection values will be stringified due to JS Object restrictions: ${jsonStr}. Set mapAsMap: true to use object keys.`);
          ctx.mapKeyWarned = true;
        }
        return strKey;
      }
      return JSON.stringify(jsKey);
    }
    exports.addPairToJSMap = addPairToJSMap;
  }
});

// ../node_modules/yaml/dist/nodes/Pair.js
var require_Pair = __commonJS({
  "../node_modules/yaml/dist/nodes/Pair.js"(exports) {
    "use strict";
    var createNode = require_createNode();
    var stringifyPair = require_stringifyPair();
    var addPairToJSMap = require_addPairToJSMap();
    var identity = require_identity();
    function createPair(key, value, ctx) {
      const k = createNode.createNode(key, void 0, ctx);
      const v = createNode.createNode(value, void 0, ctx);
      return new Pair(k, v);
    }
    var Pair = class _Pair {
      constructor(key, value = null) {
        Object.defineProperty(this, identity.NODE_TYPE, { value: identity.PAIR });
        this.key = key;
        this.value = value;
      }
      clone(schema) {
        let { key, value } = this;
        if (identity.isNode(key))
          key = key.clone(schema);
        if (identity.isNode(value))
          value = value.clone(schema);
        return new _Pair(key, value);
      }
      toJSON(_, ctx) {
        const pair2 = ctx?.mapAsMap ? /* @__PURE__ */ new Map() : {};
        return addPairToJSMap.addPairToJSMap(ctx, pair2, this);
      }
      toString(ctx, onComment, onChompKeep) {
        return ctx?.doc ? stringifyPair.stringifyPair(this, ctx, onComment, onChompKeep) : JSON.stringify(this);
      }
    };
    exports.Pair = Pair;
    exports.createPair = createPair;
  }
});

// ../node_modules/yaml/dist/stringify/stringifyCollection.js
var require_stringifyCollection = __commonJS({
  "../node_modules/yaml/dist/stringify/stringifyCollection.js"(exports) {
    "use strict";
    var identity = require_identity();
    var stringify = require_stringify();
    var stringifyComment = require_stringifyComment();
    function stringifyCollection(collection, ctx, options) {
      const flow = ctx.inFlow ?? collection.flow;
      const stringify2 = flow ? stringifyFlowCollection : stringifyBlockCollection;
      return stringify2(collection, ctx, options);
    }
    function stringifyBlockCollection({ comment, items }, ctx, { blockItemPrefix, flowChars, itemIndent, onChompKeep, onComment }) {
      const { indent, options: { commentString } } = ctx;
      const itemCtx = Object.assign({}, ctx, { indent: itemIndent, type: null });
      let chompKeep = false;
      const lines = [];
      for (let i = 0; i < items.length; ++i) {
        const item = items[i];
        let comment2 = null;
        if (identity.isNode(item)) {
          if (!chompKeep && item.spaceBefore)
            lines.push("");
          addCommentBefore(ctx, lines, item.commentBefore, chompKeep);
          if (item.comment)
            comment2 = item.comment;
        } else if (identity.isPair(item)) {
          const ik = identity.isNode(item.key) ? item.key : null;
          if (ik) {
            if (!chompKeep && ik.spaceBefore)
              lines.push("");
            addCommentBefore(ctx, lines, ik.commentBefore, chompKeep);
          }
        }
        chompKeep = false;
        let str2 = stringify.stringify(item, itemCtx, () => comment2 = null, () => chompKeep = true);
        if (comment2)
          str2 += stringifyComment.lineComment(str2, itemIndent, commentString(comment2));
        if (chompKeep && comment2)
          chompKeep = false;
        lines.push(blockItemPrefix + str2);
      }
      let str;
      if (lines.length === 0) {
        str = flowChars.start + flowChars.end;
      } else {
        str = lines[0];
        for (let i = 1; i < lines.length; ++i) {
          const line = lines[i];
          str += line ? `
${indent}${line}` : "\n";
        }
      }
      if (comment) {
        str += "\n" + stringifyComment.indentComment(commentString(comment), indent);
        if (onComment)
          onComment();
      } else if (chompKeep && onChompKeep)
        onChompKeep();
      return str;
    }
    function stringifyFlowCollection({ items }, ctx, { flowChars, itemIndent }) {
      const { indent, indentStep, flowCollectionPadding: fcPadding, options: { commentString } } = ctx;
      itemIndent += indentStep;
      const itemCtx = Object.assign({}, ctx, {
        indent: itemIndent,
        inFlow: true,
        type: null
      });
      let reqNewline = false;
      let linesAtValue = 0;
      const lines = [];
      for (let i = 0; i < items.length; ++i) {
        const item = items[i];
        let comment = null;
        if (identity.isNode(item)) {
          if (item.spaceBefore)
            lines.push("");
          addCommentBefore(ctx, lines, item.commentBefore, false);
          if (item.comment)
            comment = item.comment;
        } else if (identity.isPair(item)) {
          const ik = identity.isNode(item.key) ? item.key : null;
          if (ik) {
            if (ik.spaceBefore)
              lines.push("");
            addCommentBefore(ctx, lines, ik.commentBefore, false);
            if (ik.comment)
              reqNewline = true;
          }
          const iv = identity.isNode(item.value) ? item.value : null;
          if (iv) {
            if (iv.comment)
              comment = iv.comment;
            if (iv.commentBefore)
              reqNewline = true;
          } else if (item.value == null && ik?.comment) {
            comment = ik.comment;
          }
        }
        if (comment)
          reqNewline = true;
        let str = stringify.stringify(item, itemCtx, () => comment = null);
        reqNewline || (reqNewline = lines.length > linesAtValue || str.includes("\n"));
        if (i < items.length - 1) {
          str += ",";
        } else if (ctx.options.trailingComma) {
          if (ctx.options.lineWidth > 0) {
            reqNewline || (reqNewline = lines.reduce((sum, line) => sum + line.length + 2, 2) + (str.length + 2) > ctx.options.lineWidth);
          }
          if (reqNewline) {
            str += ",";
          }
        }
        if (comment)
          str += stringifyComment.lineComment(str, itemIndent, commentString(comment));
        lines.push(str);
        linesAtValue = lines.length;
      }
      const { start, end } = flowChars;
      if (lines.length === 0) {
        return start + end;
      } else {
        if (!reqNewline) {
          const len = lines.reduce((sum, line) => sum + line.length + 2, 2);
          reqNewline = ctx.options.lineWidth > 0 && len > ctx.options.lineWidth;
        }
        if (reqNewline) {
          let str = start;
          for (const line of lines)
            str += line ? `
${indentStep}${indent}${line}` : "\n";
          return `${str}
${indent}${end}`;
        } else {
          return `${start}${fcPadding}${lines.join(" ")}${fcPadding}${end}`;
        }
      }
    }
    function addCommentBefore({ indent, options: { commentString } }, lines, comment, chompKeep) {
      if (comment && chompKeep)
        comment = comment.replace(/^\n+/, "");
      if (comment) {
        const ic = stringifyComment.indentComment(commentString(comment), indent);
        lines.push(ic.trimStart());
      }
    }
    exports.stringifyCollection = stringifyCollection;
  }
});

// ../node_modules/yaml/dist/nodes/YAMLMap.js
var require_YAMLMap = __commonJS({
  "../node_modules/yaml/dist/nodes/YAMLMap.js"(exports) {
    "use strict";
    var stringifyCollection = require_stringifyCollection();
    var addPairToJSMap = require_addPairToJSMap();
    var Collection = require_Collection();
    var identity = require_identity();
    var Pair = require_Pair();
    var Scalar = require_Scalar();
    function findPair(items, key) {
      const k = identity.isScalar(key) ? key.value : key;
      for (const it of items) {
        if (identity.isPair(it)) {
          if (it.key === key || it.key === k)
            return it;
          if (identity.isScalar(it.key) && it.key.value === k)
            return it;
        }
      }
      return void 0;
    }
    var YAMLMap = class extends Collection.Collection {
      static get tagName() {
        return "tag:yaml.org,2002:map";
      }
      constructor(schema) {
        super(identity.MAP, schema);
        this.items = [];
      }
      /**
       * A generic collection parsing method that can be extended
       * to other node classes that inherit from YAMLMap
       */
      static from(schema, obj, ctx) {
        const { keepUndefined, replacer } = ctx;
        const map = new this(schema);
        const add = (key, value) => {
          if (typeof replacer === "function")
            value = replacer.call(obj, key, value);
          else if (Array.isArray(replacer) && !replacer.includes(key))
            return;
          if (value !== void 0 || keepUndefined)
            map.items.push(Pair.createPair(key, value, ctx));
        };
        if (obj instanceof Map) {
          for (const [key, value] of obj)
            add(key, value);
        } else if (obj && typeof obj === "object") {
          for (const key of Object.keys(obj))
            add(key, obj[key]);
        }
        if (typeof schema.sortMapEntries === "function") {
          map.items.sort(schema.sortMapEntries);
        }
        return map;
      }
      /**
       * Adds a value to the collection.
       *
       * @param overwrite - If not set `true`, using a key that is already in the
       *   collection will throw. Otherwise, overwrites the previous value.
       */
      add(pair2, overwrite) {
        let _pair;
        if (identity.isPair(pair2))
          _pair = pair2;
        else if (!pair2 || typeof pair2 !== "object" || !("key" in pair2)) {
          _pair = new Pair.Pair(pair2, pair2?.value);
        } else
          _pair = new Pair.Pair(pair2.key, pair2.value);
        const prev = findPair(this.items, _pair.key);
        const sortEntries = this.schema?.sortMapEntries;
        if (prev) {
          if (!overwrite)
            throw new Error(`Key ${_pair.key} already set`);
          if (identity.isScalar(prev.value) && Scalar.isScalarValue(_pair.value))
            prev.value.value = _pair.value;
          else
            prev.value = _pair.value;
        } else if (sortEntries) {
          const i = this.items.findIndex((item) => sortEntries(_pair, item) < 0);
          if (i === -1)
            this.items.push(_pair);
          else
            this.items.splice(i, 0, _pair);
        } else {
          this.items.push(_pair);
        }
      }
      delete(key) {
        const it = findPair(this.items, key);
        if (!it)
          return false;
        const del = this.items.splice(this.items.indexOf(it), 1);
        return del.length > 0;
      }
      get(key, keepScalar) {
        const it = findPair(this.items, key);
        const node = it?.value;
        return (!keepScalar && identity.isScalar(node) ? node.value : node) ?? void 0;
      }
      has(key) {
        return !!findPair(this.items, key);
      }
      set(key, value) {
        this.add(new Pair.Pair(key, value), true);
      }
      /**
       * @param ctx - Conversion context, originally set in Document#toJS()
       * @param {Class} Type - If set, forces the returned collection type
       * @returns Instance of Type, Map, or Object
       */
      toJSON(_, ctx, Type) {
        const map = Type ? new Type() : ctx?.mapAsMap ? /* @__PURE__ */ new Map() : {};
        if (ctx?.onCreate)
          ctx.onCreate(map);
        for (const item of this.items)
          addPairToJSMap.addPairToJSMap(ctx, map, item);
        return map;
      }
      toString(ctx, onComment, onChompKeep) {
        if (!ctx)
          return JSON.stringify(this);
        for (const item of this.items) {
          if (!identity.isPair(item))
            throw new Error(`Map items must all be pairs; found ${JSON.stringify(item)} instead`);
        }
        if (!ctx.allNullValues && this.hasAllNullValues(false))
          ctx = Object.assign({}, ctx, { allNullValues: true });
        return stringifyCollection.stringifyCollection(this, ctx, {
          blockItemPrefix: "",
          flowChars: { start: "{", end: "}" },
          itemIndent: ctx.indent || "",
          onChompKeep,
          onComment
        });
      }
    };
    exports.YAMLMap = YAMLMap;
    exports.findPair = findPair;
  }
});

// ../node_modules/yaml/dist/schema/common/map.js
var require_map = __commonJS({
  "../node_modules/yaml/dist/schema/common/map.js"(exports) {
    "use strict";
    var identity = require_identity();
    var YAMLMap = require_YAMLMap();
    var map = {
      collection: "map",
      default: true,
      nodeClass: YAMLMap.YAMLMap,
      tag: "tag:yaml.org,2002:map",
      resolve(map2, onError) {
        if (!identity.isMap(map2))
          onError("Expected a mapping for this tag");
        return map2;
      },
      createNode: (schema, obj, ctx) => YAMLMap.YAMLMap.from(schema, obj, ctx)
    };
    exports.map = map;
  }
});

// ../node_modules/yaml/dist/nodes/YAMLSeq.js
var require_YAMLSeq = __commonJS({
  "../node_modules/yaml/dist/nodes/YAMLSeq.js"(exports) {
    "use strict";
    var createNode = require_createNode();
    var stringifyCollection = require_stringifyCollection();
    var Collection = require_Collection();
    var identity = require_identity();
    var Scalar = require_Scalar();
    var toJS = require_toJS();
    var YAMLSeq = class extends Collection.Collection {
      static get tagName() {
        return "tag:yaml.org,2002:seq";
      }
      constructor(schema) {
        super(identity.SEQ, schema);
        this.items = [];
      }
      add(value) {
        this.items.push(value);
      }
      /**
       * Removes a value from the collection.
       *
       * `key` must contain a representation of an integer for this to succeed.
       * It may be wrapped in a `Scalar`.
       *
       * @returns `true` if the item was found and removed.
       */
      delete(key) {
        const idx = asItemIndex(key);
        if (typeof idx !== "number")
          return false;
        const del = this.items.splice(idx, 1);
        return del.length > 0;
      }
      get(key, keepScalar) {
        const idx = asItemIndex(key);
        if (typeof idx !== "number")
          return void 0;
        const it = this.items[idx];
        return !keepScalar && identity.isScalar(it) ? it.value : it;
      }
      /**
       * Checks if the collection includes a value with the key `key`.
       *
       * `key` must contain a representation of an integer for this to succeed.
       * It may be wrapped in a `Scalar`.
       */
      has(key) {
        const idx = asItemIndex(key);
        return typeof idx === "number" && idx < this.items.length;
      }
      /**
       * Sets a value in this collection. For `!!set`, `value` needs to be a
       * boolean to add/remove the item from the set.
       *
       * If `key` does not contain a representation of an integer, this will throw.
       * It may be wrapped in a `Scalar`.
       */
      set(key, value) {
        const idx = asItemIndex(key);
        if (typeof idx !== "number")
          throw new Error(`Expected a valid index, not ${key}.`);
        const prev = this.items[idx];
        if (identity.isScalar(prev) && Scalar.isScalarValue(value))
          prev.value = value;
        else
          this.items[idx] = value;
      }
      toJSON(_, ctx) {
        const seq = [];
        if (ctx?.onCreate)
          ctx.onCreate(seq);
        let i = 0;
        for (const item of this.items)
          seq.push(toJS.toJS(item, String(i++), ctx));
        return seq;
      }
      toString(ctx, onComment, onChompKeep) {
        if (!ctx)
          return JSON.stringify(this);
        return stringifyCollection.stringifyCollection(this, ctx, {
          blockItemPrefix: "- ",
          flowChars: { start: "[", end: "]" },
          itemIndent: (ctx.indent || "") + "  ",
          onChompKeep,
          onComment
        });
      }
      static from(schema, obj, ctx) {
        const { replacer } = ctx;
        const seq = new this(schema);
        if (obj && Symbol.iterator in Object(obj)) {
          let i = 0;
          for (let it of obj) {
            if (typeof replacer === "function") {
              const key = obj instanceof Set ? it : String(i++);
              it = replacer.call(obj, key, it);
            }
            seq.items.push(createNode.createNode(it, void 0, ctx));
          }
        }
        return seq;
      }
    };
    function asItemIndex(key) {
      let idx = identity.isScalar(key) ? key.value : key;
      if (idx && typeof idx === "string")
        idx = Number(idx);
      return typeof idx === "number" && Number.isInteger(idx) && idx >= 0 ? idx : null;
    }
    exports.YAMLSeq = YAMLSeq;
  }
});

// ../node_modules/yaml/dist/schema/common/seq.js
var require_seq = __commonJS({
  "../node_modules/yaml/dist/schema/common/seq.js"(exports) {
    "use strict";
    var identity = require_identity();
    var YAMLSeq = require_YAMLSeq();
    var seq = {
      collection: "seq",
      default: true,
      nodeClass: YAMLSeq.YAMLSeq,
      tag: "tag:yaml.org,2002:seq",
      resolve(seq2, onError) {
        if (!identity.isSeq(seq2))
          onError("Expected a sequence for this tag");
        return seq2;
      },
      createNode: (schema, obj, ctx) => YAMLSeq.YAMLSeq.from(schema, obj, ctx)
    };
    exports.seq = seq;
  }
});

// ../node_modules/yaml/dist/schema/common/string.js
var require_string = __commonJS({
  "../node_modules/yaml/dist/schema/common/string.js"(exports) {
    "use strict";
    var stringifyString = require_stringifyString();
    var string = {
      identify: (value) => typeof value === "string",
      default: true,
      tag: "tag:yaml.org,2002:str",
      resolve: (str) => str,
      stringify(item, ctx, onComment, onChompKeep) {
        ctx = Object.assign({ actualString: true }, ctx);
        return stringifyString.stringifyString(item, ctx, onComment, onChompKeep);
      }
    };
    exports.string = string;
  }
});

// ../node_modules/yaml/dist/schema/common/null.js
var require_null = __commonJS({
  "../node_modules/yaml/dist/schema/common/null.js"(exports) {
    "use strict";
    var Scalar = require_Scalar();
    var nullTag = {
      identify: (value) => value == null,
      createNode: () => new Scalar.Scalar(null),
      default: true,
      tag: "tag:yaml.org,2002:null",
      test: /^(?:~|[Nn]ull|NULL)?$/,
      resolve: () => new Scalar.Scalar(null),
      stringify: ({ source }, ctx) => typeof source === "string" && nullTag.test.test(source) ? source : ctx.options.nullStr
    };
    exports.nullTag = nullTag;
  }
});

// ../node_modules/yaml/dist/schema/core/bool.js
var require_bool = __commonJS({
  "../node_modules/yaml/dist/schema/core/bool.js"(exports) {
    "use strict";
    var Scalar = require_Scalar();
    var boolTag = {
      identify: (value) => typeof value === "boolean",
      default: true,
      tag: "tag:yaml.org,2002:bool",
      test: /^(?:[Tt]rue|TRUE|[Ff]alse|FALSE)$/,
      resolve: (str) => new Scalar.Scalar(str[0] === "t" || str[0] === "T"),
      stringify({ source, value }, ctx) {
        if (source && boolTag.test.test(source)) {
          const sv = source[0] === "t" || source[0] === "T";
          if (value === sv)
            return source;
        }
        return value ? ctx.options.trueStr : ctx.options.falseStr;
      }
    };
    exports.boolTag = boolTag;
  }
});

// ../node_modules/yaml/dist/stringify/stringifyNumber.js
var require_stringifyNumber = __commonJS({
  "../node_modules/yaml/dist/stringify/stringifyNumber.js"(exports) {
    "use strict";
    function stringifyNumber({ format: format2, minFractionDigits, tag, value }) {
      if (typeof value === "bigint")
        return String(value);
      const num = typeof value === "number" ? value : Number(value);
      if (!isFinite(num))
        return isNaN(num) ? ".nan" : num < 0 ? "-.inf" : ".inf";
      let n = Object.is(value, -0) ? "-0" : JSON.stringify(value);
      if (!format2 && minFractionDigits && (!tag || tag === "tag:yaml.org,2002:float") && /^-?\d/.test(n) && !n.includes("e")) {
        let i = n.indexOf(".");
        if (i < 0) {
          i = n.length;
          n += ".";
        }
        let d = minFractionDigits - (n.length - i - 1);
        while (d-- > 0)
          n += "0";
      }
      return n;
    }
    exports.stringifyNumber = stringifyNumber;
  }
});

// ../node_modules/yaml/dist/schema/core/float.js
var require_float = __commonJS({
  "../node_modules/yaml/dist/schema/core/float.js"(exports) {
    "use strict";
    var Scalar = require_Scalar();
    var stringifyNumber = require_stringifyNumber();
    var floatNaN = {
      identify: (value) => typeof value === "number",
      default: true,
      tag: "tag:yaml.org,2002:float",
      test: /^(?:[-+]?\.(?:inf|Inf|INF)|\.nan|\.NaN|\.NAN)$/,
      resolve: (str) => str.slice(-3).toLowerCase() === "nan" ? NaN : str[0] === "-" ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY,
      stringify: stringifyNumber.stringifyNumber
    };
    var floatExp = {
      identify: (value) => typeof value === "number",
      default: true,
      tag: "tag:yaml.org,2002:float",
      format: "EXP",
      test: /^[-+]?(?:\.[0-9]+|[0-9]+(?:\.[0-9]*)?)[eE][-+]?[0-9]+$/,
      resolve: (str) => parseFloat(str),
      stringify(node) {
        const num = Number(node.value);
        return isFinite(num) ? num.toExponential() : stringifyNumber.stringifyNumber(node);
      }
    };
    var float = {
      identify: (value) => typeof value === "number",
      default: true,
      tag: "tag:yaml.org,2002:float",
      test: /^[-+]?(?:\.[0-9]+|[0-9]+\.[0-9]*)$/,
      resolve(str) {
        const node = new Scalar.Scalar(parseFloat(str));
        const dot = str.indexOf(".");
        if (dot !== -1 && str[str.length - 1] === "0")
          node.minFractionDigits = str.length - dot - 1;
        return node;
      },
      stringify: stringifyNumber.stringifyNumber
    };
    exports.float = float;
    exports.floatExp = floatExp;
    exports.floatNaN = floatNaN;
  }
});

// ../node_modules/yaml/dist/schema/core/int.js
var require_int = __commonJS({
  "../node_modules/yaml/dist/schema/core/int.js"(exports) {
    "use strict";
    var stringifyNumber = require_stringifyNumber();
    var intIdentify = (value) => typeof value === "bigint" || Number.isInteger(value);
    var intResolve = (str, offset, radix, { intAsBigInt }) => intAsBigInt ? BigInt(str) : parseInt(str.substring(offset), radix);
    function intStringify(node, radix, prefix2) {
      const { value } = node;
      if (intIdentify(value) && value >= 0)
        return prefix2 + value.toString(radix);
      return stringifyNumber.stringifyNumber(node);
    }
    var intOct = {
      identify: (value) => intIdentify(value) && value >= 0,
      default: true,
      tag: "tag:yaml.org,2002:int",
      format: "OCT",
      test: /^0o[0-7]+$/,
      resolve: (str, _onError, opt) => intResolve(str, 2, 8, opt),
      stringify: (node) => intStringify(node, 8, "0o")
    };
    var int = {
      identify: intIdentify,
      default: true,
      tag: "tag:yaml.org,2002:int",
      test: /^[-+]?[0-9]+$/,
      resolve: (str, _onError, opt) => intResolve(str, 0, 10, opt),
      stringify: stringifyNumber.stringifyNumber
    };
    var intHex = {
      identify: (value) => intIdentify(value) && value >= 0,
      default: true,
      tag: "tag:yaml.org,2002:int",
      format: "HEX",
      test: /^0x[0-9a-fA-F]+$/,
      resolve: (str, _onError, opt) => intResolve(str, 2, 16, opt),
      stringify: (node) => intStringify(node, 16, "0x")
    };
    exports.int = int;
    exports.intHex = intHex;
    exports.intOct = intOct;
  }
});

// ../node_modules/yaml/dist/schema/core/schema.js
var require_schema2 = __commonJS({
  "../node_modules/yaml/dist/schema/core/schema.js"(exports) {
    "use strict";
    var map = require_map();
    var _null = require_null();
    var seq = require_seq();
    var string = require_string();
    var bool = require_bool();
    var float = require_float();
    var int = require_int();
    var schema = [
      map.map,
      seq.seq,
      string.string,
      _null.nullTag,
      bool.boolTag,
      int.intOct,
      int.int,
      int.intHex,
      float.floatNaN,
      float.floatExp,
      float.float
    ];
    exports.schema = schema;
  }
});

// ../node_modules/yaml/dist/schema/json/schema.js
var require_schema3 = __commonJS({
  "../node_modules/yaml/dist/schema/json/schema.js"(exports) {
    "use strict";
    var Scalar = require_Scalar();
    var map = require_map();
    var seq = require_seq();
    function intIdentify(value) {
      return typeof value === "bigint" || Number.isInteger(value);
    }
    var stringifyJSON = ({ value }) => JSON.stringify(value);
    var jsonScalars = [
      {
        identify: (value) => typeof value === "string",
        default: true,
        tag: "tag:yaml.org,2002:str",
        resolve: (str) => str,
        stringify: stringifyJSON
      },
      {
        identify: (value) => value == null,
        createNode: () => new Scalar.Scalar(null),
        default: true,
        tag: "tag:yaml.org,2002:null",
        test: /^null$/,
        resolve: () => null,
        stringify: stringifyJSON
      },
      {
        identify: (value) => typeof value === "boolean",
        default: true,
        tag: "tag:yaml.org,2002:bool",
        test: /^true$|^false$/,
        resolve: (str) => str === "true",
        stringify: stringifyJSON
      },
      {
        identify: intIdentify,
        default: true,
        tag: "tag:yaml.org,2002:int",
        test: /^-?(?:0|[1-9][0-9]*)$/,
        resolve: (str, _onError, { intAsBigInt }) => intAsBigInt ? BigInt(str) : parseInt(str, 10),
        stringify: ({ value }) => intIdentify(value) ? value.toString() : JSON.stringify(value)
      },
      {
        identify: (value) => typeof value === "number",
        default: true,
        tag: "tag:yaml.org,2002:float",
        test: /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]*)?(?:[eE][-+]?[0-9]+)?$/,
        resolve: (str) => parseFloat(str),
        stringify: stringifyJSON
      }
    ];
    var jsonError = {
      default: true,
      tag: "",
      test: /^/,
      resolve(str, onError) {
        onError(`Unresolved plain scalar ${JSON.stringify(str)}`);
        return str;
      }
    };
    var schema = [map.map, seq.seq].concat(jsonScalars, jsonError);
    exports.schema = schema;
  }
});

// ../node_modules/yaml/dist/schema/yaml-1.1/binary.js
var require_binary = __commonJS({
  "../node_modules/yaml/dist/schema/yaml-1.1/binary.js"(exports) {
    "use strict";
    var node_buffer = __require("buffer");
    var Scalar = require_Scalar();
    var stringifyString = require_stringifyString();
    var binary = {
      identify: (value) => value instanceof Uint8Array,
      // Buffer inherits from Uint8Array
      default: false,
      tag: "tag:yaml.org,2002:binary",
      /**
       * Returns a Buffer in node and an Uint8Array in browsers
       *
       * To use the resulting buffer as an image, you'll want to do something like:
       *
       *   const blob = new Blob([buffer], { type: 'image/jpeg' })
       *   document.querySelector('#photo').src = URL.createObjectURL(blob)
       */
      resolve(src, onError) {
        if (typeof node_buffer.Buffer === "function") {
          return node_buffer.Buffer.from(src, "base64");
        } else if (typeof atob === "function") {
          const str = atob(src.replace(/[\n\r]/g, ""));
          const buffer = new Uint8Array(str.length);
          for (let i = 0; i < str.length; ++i)
            buffer[i] = str.charCodeAt(i);
          return buffer;
        } else {
          onError("This environment does not support reading binary tags; either Buffer or atob is required");
          return src;
        }
      },
      stringify({ comment, type, value }, ctx, onComment, onChompKeep) {
        if (!value)
          return "";
        const buf = value;
        let str;
        if (typeof node_buffer.Buffer === "function") {
          str = buf instanceof node_buffer.Buffer ? buf.toString("base64") : node_buffer.Buffer.from(buf.buffer).toString("base64");
        } else if (typeof btoa === "function") {
          let s = "";
          for (let i = 0; i < buf.length; ++i)
            s += String.fromCharCode(buf[i]);
          str = btoa(s);
        } else {
          throw new Error("This environment does not support writing binary tags; either Buffer or btoa is required");
        }
        type ?? (type = Scalar.Scalar.BLOCK_LITERAL);
        if (type !== Scalar.Scalar.QUOTE_DOUBLE) {
          const lineWidth = Math.max(ctx.options.lineWidth - ctx.indent.length, ctx.options.minContentWidth);
          const n = Math.ceil(str.length / lineWidth);
          const lines = new Array(n);
          for (let i = 0, o = 0; i < n; ++i, o += lineWidth) {
            lines[i] = str.substr(o, lineWidth);
          }
          str = lines.join(type === Scalar.Scalar.BLOCK_LITERAL ? "\n" : " ");
        }
        return stringifyString.stringifyString({ comment, type, value: str }, ctx, onComment, onChompKeep);
      }
    };
    exports.binary = binary;
  }
});

// ../node_modules/yaml/dist/schema/yaml-1.1/pairs.js
var require_pairs = __commonJS({
  "../node_modules/yaml/dist/schema/yaml-1.1/pairs.js"(exports) {
    "use strict";
    var identity = require_identity();
    var Pair = require_Pair();
    var Scalar = require_Scalar();
    var YAMLSeq = require_YAMLSeq();
    function resolvePairs(seq, onError) {
      if (identity.isSeq(seq)) {
        for (let i = 0; i < seq.items.length; ++i) {
          let item = seq.items[i];
          if (identity.isPair(item))
            continue;
          else if (identity.isMap(item)) {
            if (item.items.length > 1)
              onError("Each pair must have its own sequence indicator");
            const pair2 = item.items[0] || new Pair.Pair(new Scalar.Scalar(null));
            if (item.commentBefore)
              pair2.key.commentBefore = pair2.key.commentBefore ? `${item.commentBefore}
${pair2.key.commentBefore}` : item.commentBefore;
            if (item.comment) {
              const cn = pair2.value ?? pair2.key;
              cn.comment = cn.comment ? `${item.comment}
${cn.comment}` : item.comment;
            }
            item = pair2;
          }
          seq.items[i] = identity.isPair(item) ? item : new Pair.Pair(item);
        }
      } else
        onError("Expected a sequence for this tag");
      return seq;
    }
    function createPairs(schema, iterable, ctx) {
      const { replacer } = ctx;
      const pairs2 = new YAMLSeq.YAMLSeq(schema);
      pairs2.tag = "tag:yaml.org,2002:pairs";
      let i = 0;
      if (iterable && Symbol.iterator in Object(iterable))
        for (let it of iterable) {
          if (typeof replacer === "function")
            it = replacer.call(iterable, String(i++), it);
          let key, value;
          if (Array.isArray(it)) {
            if (it.length === 2) {
              key = it[0];
              value = it[1];
            } else
              throw new TypeError(`Expected [key, value] tuple: ${it}`);
          } else if (it && it instanceof Object) {
            const keys = Object.keys(it);
            if (keys.length === 1) {
              key = keys[0];
              value = it[key];
            } else {
              throw new TypeError(`Expected tuple with one key, not ${keys.length} keys`);
            }
          } else {
            key = it;
          }
          pairs2.items.push(Pair.createPair(key, value, ctx));
        }
      return pairs2;
    }
    var pairs = {
      collection: "seq",
      default: false,
      tag: "tag:yaml.org,2002:pairs",
      resolve: resolvePairs,
      createNode: createPairs
    };
    exports.createPairs = createPairs;
    exports.pairs = pairs;
    exports.resolvePairs = resolvePairs;
  }
});

// ../node_modules/yaml/dist/schema/yaml-1.1/omap.js
var require_omap = __commonJS({
  "../node_modules/yaml/dist/schema/yaml-1.1/omap.js"(exports) {
    "use strict";
    var identity = require_identity();
    var toJS = require_toJS();
    var YAMLMap = require_YAMLMap();
    var YAMLSeq = require_YAMLSeq();
    var pairs = require_pairs();
    var YAMLOMap = class _YAMLOMap extends YAMLSeq.YAMLSeq {
      constructor() {
        super();
        this.add = YAMLMap.YAMLMap.prototype.add.bind(this);
        this.delete = YAMLMap.YAMLMap.prototype.delete.bind(this);
        this.get = YAMLMap.YAMLMap.prototype.get.bind(this);
        this.has = YAMLMap.YAMLMap.prototype.has.bind(this);
        this.set = YAMLMap.YAMLMap.prototype.set.bind(this);
        this.tag = _YAMLOMap.tag;
      }
      /**
       * If `ctx` is given, the return type is actually `Map<unknown, unknown>`,
       * but TypeScript won't allow widening the signature of a child method.
       */
      toJSON(_, ctx) {
        if (!ctx)
          return super.toJSON(_);
        const map = /* @__PURE__ */ new Map();
        if (ctx?.onCreate)
          ctx.onCreate(map);
        for (const pair2 of this.items) {
          let key, value;
          if (identity.isPair(pair2)) {
            key = toJS.toJS(pair2.key, "", ctx);
            value = toJS.toJS(pair2.value, key, ctx);
          } else {
            key = toJS.toJS(pair2, "", ctx);
          }
          if (map.has(key))
            throw new Error("Ordered maps must not include duplicate keys");
          map.set(key, value);
        }
        return map;
      }
      static from(schema, iterable, ctx) {
        const pairs$1 = pairs.createPairs(schema, iterable, ctx);
        const omap2 = new this();
        omap2.items = pairs$1.items;
        return omap2;
      }
    };
    YAMLOMap.tag = "tag:yaml.org,2002:omap";
    var omap = {
      collection: "seq",
      identify: (value) => value instanceof Map,
      nodeClass: YAMLOMap,
      default: false,
      tag: "tag:yaml.org,2002:omap",
      resolve(seq, onError) {
        const pairs$1 = pairs.resolvePairs(seq, onError);
        const seenKeys = [];
        for (const { key } of pairs$1.items) {
          if (identity.isScalar(key)) {
            if (seenKeys.includes(key.value)) {
              onError(`Ordered maps must not include duplicate keys: ${key.value}`);
            } else {
              seenKeys.push(key.value);
            }
          }
        }
        return Object.assign(new YAMLOMap(), pairs$1);
      },
      createNode: (schema, iterable, ctx) => YAMLOMap.from(schema, iterable, ctx)
    };
    exports.YAMLOMap = YAMLOMap;
    exports.omap = omap;
  }
});

// ../node_modules/yaml/dist/schema/yaml-1.1/bool.js
var require_bool2 = __commonJS({
  "../node_modules/yaml/dist/schema/yaml-1.1/bool.js"(exports) {
    "use strict";
    var Scalar = require_Scalar();
    function boolStringify({ value, source }, ctx) {
      const boolObj = value ? trueTag : falseTag;
      if (source && boolObj.test.test(source))
        return source;
      return value ? ctx.options.trueStr : ctx.options.falseStr;
    }
    var trueTag = {
      identify: (value) => value === true,
      default: true,
      tag: "tag:yaml.org,2002:bool",
      test: /^(?:Y|y|[Yy]es|YES|[Tt]rue|TRUE|[Oo]n|ON)$/,
      resolve: () => new Scalar.Scalar(true),
      stringify: boolStringify
    };
    var falseTag = {
      identify: (value) => value === false,
      default: true,
      tag: "tag:yaml.org,2002:bool",
      test: /^(?:N|n|[Nn]o|NO|[Ff]alse|FALSE|[Oo]ff|OFF)$/,
      resolve: () => new Scalar.Scalar(false),
      stringify: boolStringify
    };
    exports.falseTag = falseTag;
    exports.trueTag = trueTag;
  }
});

// ../node_modules/yaml/dist/schema/yaml-1.1/float.js
var require_float2 = __commonJS({
  "../node_modules/yaml/dist/schema/yaml-1.1/float.js"(exports) {
    "use strict";
    var Scalar = require_Scalar();
    var stringifyNumber = require_stringifyNumber();
    var floatNaN = {
      identify: (value) => typeof value === "number",
      default: true,
      tag: "tag:yaml.org,2002:float",
      test: /^(?:[-+]?\.(?:inf|Inf|INF)|\.nan|\.NaN|\.NAN)$/,
      resolve: (str) => str.slice(-3).toLowerCase() === "nan" ? NaN : str[0] === "-" ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY,
      stringify: stringifyNumber.stringifyNumber
    };
    var floatExp = {
      identify: (value) => typeof value === "number",
      default: true,
      tag: "tag:yaml.org,2002:float",
      format: "EXP",
      test: /^[-+]?(?:[0-9][0-9_]*)?(?:\.[0-9_]*)?[eE][-+]?[0-9]+$/,
      resolve: (str) => parseFloat(str.replace(/_/g, "")),
      stringify(node) {
        const num = Number(node.value);
        return isFinite(num) ? num.toExponential() : stringifyNumber.stringifyNumber(node);
      }
    };
    var float = {
      identify: (value) => typeof value === "number",
      default: true,
      tag: "tag:yaml.org,2002:float",
      test: /^[-+]?(?:[0-9][0-9_]*)?\.[0-9_]*$/,
      resolve(str) {
        const node = new Scalar.Scalar(parseFloat(str.replace(/_/g, "")));
        const dot = str.indexOf(".");
        if (dot !== -1) {
          const f = str.substring(dot + 1).replace(/_/g, "");
          if (f[f.length - 1] === "0")
            node.minFractionDigits = f.length;
        }
        return node;
      },
      stringify: stringifyNumber.stringifyNumber
    };
    exports.float = float;
    exports.floatExp = floatExp;
    exports.floatNaN = floatNaN;
  }
});

// ../node_modules/yaml/dist/schema/yaml-1.1/int.js
var require_int2 = __commonJS({
  "../node_modules/yaml/dist/schema/yaml-1.1/int.js"(exports) {
    "use strict";
    var stringifyNumber = require_stringifyNumber();
    var intIdentify = (value) => typeof value === "bigint" || Number.isInteger(value);
    function intResolve(str, offset, radix, { intAsBigInt }) {
      const sign = str[0];
      if (sign === "-" || sign === "+")
        offset += 1;
      str = str.substring(offset).replace(/_/g, "");
      if (intAsBigInt) {
        switch (radix) {
          case 2:
            str = `0b${str}`;
            break;
          case 8:
            str = `0o${str}`;
            break;
          case 16:
            str = `0x${str}`;
            break;
        }
        const n2 = BigInt(str);
        return sign === "-" ? BigInt(-1) * n2 : n2;
      }
      const n = parseInt(str, radix);
      return sign === "-" ? -1 * n : n;
    }
    function intStringify(node, radix, prefix2) {
      const { value } = node;
      if (intIdentify(value)) {
        const str = value.toString(radix);
        return value < 0 ? "-" + prefix2 + str.substr(1) : prefix2 + str;
      }
      return stringifyNumber.stringifyNumber(node);
    }
    var intBin = {
      identify: intIdentify,
      default: true,
      tag: "tag:yaml.org,2002:int",
      format: "BIN",
      test: /^[-+]?0b[0-1_]+$/,
      resolve: (str, _onError, opt) => intResolve(str, 2, 2, opt),
      stringify: (node) => intStringify(node, 2, "0b")
    };
    var intOct = {
      identify: intIdentify,
      default: true,
      tag: "tag:yaml.org,2002:int",
      format: "OCT",
      test: /^[-+]?0[0-7_]+$/,
      resolve: (str, _onError, opt) => intResolve(str, 1, 8, opt),
      stringify: (node) => intStringify(node, 8, "0")
    };
    var int = {
      identify: intIdentify,
      default: true,
      tag: "tag:yaml.org,2002:int",
      test: /^[-+]?[0-9][0-9_]*$/,
      resolve: (str, _onError, opt) => intResolve(str, 0, 10, opt),
      stringify: stringifyNumber.stringifyNumber
    };
    var intHex = {
      identify: intIdentify,
      default: true,
      tag: "tag:yaml.org,2002:int",
      format: "HEX",
      test: /^[-+]?0x[0-9a-fA-F_]+$/,
      resolve: (str, _onError, opt) => intResolve(str, 2, 16, opt),
      stringify: (node) => intStringify(node, 16, "0x")
    };
    exports.int = int;
    exports.intBin = intBin;
    exports.intHex = intHex;
    exports.intOct = intOct;
  }
});

// ../node_modules/yaml/dist/schema/yaml-1.1/set.js
var require_set = __commonJS({
  "../node_modules/yaml/dist/schema/yaml-1.1/set.js"(exports) {
    "use strict";
    var identity = require_identity();
    var Pair = require_Pair();
    var YAMLMap = require_YAMLMap();
    var YAMLSet = class _YAMLSet extends YAMLMap.YAMLMap {
      constructor(schema) {
        super(schema);
        this.tag = _YAMLSet.tag;
      }
      add(key) {
        let pair2;
        if (identity.isPair(key))
          pair2 = key;
        else if (key && typeof key === "object" && "key" in key && "value" in key && key.value === null)
          pair2 = new Pair.Pair(key.key, null);
        else
          pair2 = new Pair.Pair(key, null);
        const prev = YAMLMap.findPair(this.items, pair2.key);
        if (!prev)
          this.items.push(pair2);
      }
      /**
       * If `keepPair` is `true`, returns the Pair matching `key`.
       * Otherwise, returns the value of that Pair's key.
       */
      get(key, keepPair) {
        const pair2 = YAMLMap.findPair(this.items, key);
        return !keepPair && identity.isPair(pair2) ? identity.isScalar(pair2.key) ? pair2.key.value : pair2.key : pair2;
      }
      set(key, value) {
        if (typeof value !== "boolean")
          throw new Error(`Expected boolean value for set(key, value) in a YAML set, not ${typeof value}`);
        const prev = YAMLMap.findPair(this.items, key);
        if (prev && !value) {
          this.items.splice(this.items.indexOf(prev), 1);
        } else if (!prev && value) {
          this.items.push(new Pair.Pair(key));
        }
      }
      toJSON(_, ctx) {
        return super.toJSON(_, ctx, Set);
      }
      toString(ctx, onComment, onChompKeep) {
        if (!ctx)
          return JSON.stringify(this);
        if (this.hasAllNullValues(true))
          return super.toString(Object.assign({}, ctx, { allNullValues: true }), onComment, onChompKeep);
        else
          throw new Error("Set items must all have null values");
      }
      static from(schema, iterable, ctx) {
        const { replacer } = ctx;
        const set2 = new this(schema);
        if (iterable && Symbol.iterator in Object(iterable))
          for (let value of iterable) {
            if (typeof replacer === "function")
              value = replacer.call(iterable, value, value);
            set2.items.push(Pair.createPair(value, null, ctx));
          }
        return set2;
      }
    };
    YAMLSet.tag = "tag:yaml.org,2002:set";
    var set = {
      collection: "map",
      identify: (value) => value instanceof Set,
      nodeClass: YAMLSet,
      default: false,
      tag: "tag:yaml.org,2002:set",
      createNode: (schema, iterable, ctx) => YAMLSet.from(schema, iterable, ctx),
      resolve(map, onError) {
        if (identity.isMap(map)) {
          if (map.hasAllNullValues(true))
            return Object.assign(new YAMLSet(), map);
          else
            onError("Set items must all have null values");
        } else
          onError("Expected a mapping for this tag");
        return map;
      }
    };
    exports.YAMLSet = YAMLSet;
    exports.set = set;
  }
});

// ../node_modules/yaml/dist/schema/yaml-1.1/timestamp.js
var require_timestamp = __commonJS({
  "../node_modules/yaml/dist/schema/yaml-1.1/timestamp.js"(exports) {
    "use strict";
    var stringifyNumber = require_stringifyNumber();
    function parseSexagesimal(str, asBigInt) {
      const sign = str[0];
      const parts = sign === "-" || sign === "+" ? str.substring(1) : str;
      const num = (n) => asBigInt ? BigInt(n) : Number(n);
      const res = parts.replace(/_/g, "").split(":").reduce((res2, p) => res2 * num(60) + num(p), num(0));
      return sign === "-" ? num(-1) * res : res;
    }
    function stringifySexagesimal(node) {
      let { value } = node;
      let num = (n) => n;
      if (typeof value === "bigint")
        num = (n) => BigInt(n);
      else if (isNaN(value) || !isFinite(value))
        return stringifyNumber.stringifyNumber(node);
      let sign = "";
      if (value < 0) {
        sign = "-";
        value *= num(-1);
      }
      const _60 = num(60);
      const parts = [value % _60];
      if (value < 60) {
        parts.unshift(0);
      } else {
        value = (value - parts[0]) / _60;
        parts.unshift(value % _60);
        if (value >= 60) {
          value = (value - parts[0]) / _60;
          parts.unshift(value);
        }
      }
      return sign + parts.map((n) => String(n).padStart(2, "0")).join(":").replace(/000000\d*$/, "");
    }
    var intTime = {
      identify: (value) => typeof value === "bigint" || Number.isInteger(value),
      default: true,
      tag: "tag:yaml.org,2002:int",
      format: "TIME",
      test: /^[-+]?[0-9][0-9_]*(?::[0-5]?[0-9])+$/,
      resolve: (str, _onError, { intAsBigInt }) => parseSexagesimal(str, intAsBigInt),
      stringify: stringifySexagesimal
    };
    var floatTime = {
      identify: (value) => typeof value === "number",
      default: true,
      tag: "tag:yaml.org,2002:float",
      format: "TIME",
      test: /^[-+]?[0-9][0-9_]*(?::[0-5]?[0-9])+\.[0-9_]*$/,
      resolve: (str) => parseSexagesimal(str, false),
      stringify: stringifySexagesimal
    };
    var timestamp = {
      identify: (value) => value instanceof Date,
      default: true,
      tag: "tag:yaml.org,2002:timestamp",
      // If the time zone is omitted, the timestamp is assumed to be specified in UTC. The time part
      // may be omitted altogether, resulting in a date format. In such a case, the time part is
      // assumed to be 00:00:00Z (start of day, UTC).
      test: RegExp("^([0-9]{4})-([0-9]{1,2})-([0-9]{1,2})(?:(?:t|T|[ \\t]+)([0-9]{1,2}):([0-9]{1,2}):([0-9]{1,2}(\\.[0-9]+)?)(?:[ \\t]*(Z|[-+][012]?[0-9](?::[0-9]{2})?))?)?$"),
      resolve(str) {
        const match2 = str.match(timestamp.test);
        if (!match2)
          throw new Error("!!timestamp expects a date, starting with yyyy-mm-dd");
        const [, year, month, day, hour, minute, second] = match2.map(Number);
        const millisec = match2[7] ? Number((match2[7] + "00").substr(1, 3)) : 0;
        let date = Date.UTC(year, month - 1, day, hour || 0, minute || 0, second || 0, millisec);
        const tz = match2[8];
        if (tz && tz !== "Z") {
          let d = parseSexagesimal(tz, false);
          if (Math.abs(d) < 30)
            d *= 60;
          date -= 6e4 * d;
        }
        return new Date(date);
      },
      stringify: ({ value }) => value?.toISOString().replace(/(T00:00:00)?\.000Z$/, "") ?? ""
    };
    exports.floatTime = floatTime;
    exports.intTime = intTime;
    exports.timestamp = timestamp;
  }
});

// ../node_modules/yaml/dist/schema/yaml-1.1/schema.js
var require_schema4 = __commonJS({
  "../node_modules/yaml/dist/schema/yaml-1.1/schema.js"(exports) {
    "use strict";
    var map = require_map();
    var _null = require_null();
    var seq = require_seq();
    var string = require_string();
    var binary = require_binary();
    var bool = require_bool2();
    var float = require_float2();
    var int = require_int2();
    var merge = require_merge();
    var omap = require_omap();
    var pairs = require_pairs();
    var set = require_set();
    var timestamp = require_timestamp();
    var schema = [
      map.map,
      seq.seq,
      string.string,
      _null.nullTag,
      bool.trueTag,
      bool.falseTag,
      int.intBin,
      int.intOct,
      int.int,
      int.intHex,
      float.floatNaN,
      float.floatExp,
      float.float,
      binary.binary,
      merge.merge,
      omap.omap,
      pairs.pairs,
      set.set,
      timestamp.intTime,
      timestamp.floatTime,
      timestamp.timestamp
    ];
    exports.schema = schema;
  }
});

// ../node_modules/yaml/dist/schema/tags.js
var require_tags = __commonJS({
  "../node_modules/yaml/dist/schema/tags.js"(exports) {
    "use strict";
    var map = require_map();
    var _null = require_null();
    var seq = require_seq();
    var string = require_string();
    var bool = require_bool();
    var float = require_float();
    var int = require_int();
    var schema = require_schema2();
    var schema$1 = require_schema3();
    var binary = require_binary();
    var merge = require_merge();
    var omap = require_omap();
    var pairs = require_pairs();
    var schema$2 = require_schema4();
    var set = require_set();
    var timestamp = require_timestamp();
    var schemas = /* @__PURE__ */ new Map([
      ["core", schema.schema],
      ["failsafe", [map.map, seq.seq, string.string]],
      ["json", schema$1.schema],
      ["yaml11", schema$2.schema],
      ["yaml-1.1", schema$2.schema]
    ]);
    var tagsByName = {
      binary: binary.binary,
      bool: bool.boolTag,
      float: float.float,
      floatExp: float.floatExp,
      floatNaN: float.floatNaN,
      floatTime: timestamp.floatTime,
      int: int.int,
      intHex: int.intHex,
      intOct: int.intOct,
      intTime: timestamp.intTime,
      map: map.map,
      merge: merge.merge,
      null: _null.nullTag,
      omap: omap.omap,
      pairs: pairs.pairs,
      seq: seq.seq,
      set: set.set,
      timestamp: timestamp.timestamp
    };
    var coreKnownTags = {
      "tag:yaml.org,2002:binary": binary.binary,
      "tag:yaml.org,2002:merge": merge.merge,
      "tag:yaml.org,2002:omap": omap.omap,
      "tag:yaml.org,2002:pairs": pairs.pairs,
      "tag:yaml.org,2002:set": set.set,
      "tag:yaml.org,2002:timestamp": timestamp.timestamp
    };
    function getTags(customTags, schemaName, addMergeTag) {
      const schemaTags = schemas.get(schemaName);
      if (schemaTags && !customTags) {
        return addMergeTag && !schemaTags.includes(merge.merge) ? schemaTags.concat(merge.merge) : schemaTags.slice();
      }
      let tags = schemaTags;
      if (!tags) {
        if (Array.isArray(customTags))
          tags = [];
        else {
          const keys = Array.from(schemas.keys()).filter((key) => key !== "yaml11").map((key) => JSON.stringify(key)).join(", ");
          throw new Error(`Unknown schema "${schemaName}"; use one of ${keys} or define customTags array`);
        }
      }
      if (Array.isArray(customTags)) {
        for (const tag of customTags)
          tags = tags.concat(tag);
      } else if (typeof customTags === "function") {
        tags = customTags(tags.slice());
      }
      if (addMergeTag)
        tags = tags.concat(merge.merge);
      return tags.reduce((tags2, tag) => {
        const tagObj = typeof tag === "string" ? tagsByName[tag] : tag;
        if (!tagObj) {
          const tagName = JSON.stringify(tag);
          const keys = Object.keys(tagsByName).map((key) => JSON.stringify(key)).join(", ");
          throw new Error(`Unknown custom tag ${tagName}; use one of ${keys}`);
        }
        if (!tags2.includes(tagObj))
          tags2.push(tagObj);
        return tags2;
      }, []);
    }
    exports.coreKnownTags = coreKnownTags;
    exports.getTags = getTags;
  }
});

// ../node_modules/yaml/dist/schema/Schema.js
var require_Schema = __commonJS({
  "../node_modules/yaml/dist/schema/Schema.js"(exports) {
    "use strict";
    var identity = require_identity();
    var map = require_map();
    var seq = require_seq();
    var string = require_string();
    var tags = require_tags();
    var sortMapEntriesByKey = (a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    var Schema = class _Schema {
      constructor({ compat, customTags, merge, resolveKnownTags, schema, sortMapEntries, toStringDefaults }) {
        this.compat = Array.isArray(compat) ? tags.getTags(compat, "compat") : compat ? tags.getTags(null, compat) : null;
        this.name = typeof schema === "string" && schema || "core";
        this.knownTags = resolveKnownTags ? tags.coreKnownTags : {};
        this.tags = tags.getTags(customTags, this.name, merge);
        this.toStringOptions = toStringDefaults ?? null;
        Object.defineProperty(this, identity.MAP, { value: map.map });
        Object.defineProperty(this, identity.SCALAR, { value: string.string });
        Object.defineProperty(this, identity.SEQ, { value: seq.seq });
        this.sortMapEntries = typeof sortMapEntries === "function" ? sortMapEntries : sortMapEntries === true ? sortMapEntriesByKey : null;
      }
      clone() {
        const copy = Object.create(_Schema.prototype, Object.getOwnPropertyDescriptors(this));
        copy.tags = this.tags.slice();
        return copy;
      }
    };
    exports.Schema = Schema;
  }
});

// ../node_modules/yaml/dist/stringify/stringifyDocument.js
var require_stringifyDocument = __commonJS({
  "../node_modules/yaml/dist/stringify/stringifyDocument.js"(exports) {
    "use strict";
    var identity = require_identity();
    var stringify = require_stringify();
    var stringifyComment = require_stringifyComment();
    function stringifyDocument(doc, options) {
      const lines = [];
      let hasDirectives = options.directives === true;
      if (options.directives !== false && doc.directives) {
        const dir = doc.directives.toString(doc);
        if (dir) {
          lines.push(dir);
          hasDirectives = true;
        } else if (doc.directives.docStart)
          hasDirectives = true;
      }
      if (hasDirectives)
        lines.push("---");
      const ctx = stringify.createStringifyContext(doc, options);
      const { commentString } = ctx.options;
      if (doc.commentBefore) {
        if (lines.length !== 1)
          lines.unshift("");
        const cs = commentString(doc.commentBefore);
        lines.unshift(stringifyComment.indentComment(cs, ""));
      }
      let chompKeep = false;
      let contentComment = null;
      if (doc.contents) {
        if (identity.isNode(doc.contents)) {
          if (doc.contents.spaceBefore && hasDirectives)
            lines.push("");
          if (doc.contents.commentBefore) {
            const cs = commentString(doc.contents.commentBefore);
            lines.push(stringifyComment.indentComment(cs, ""));
          }
          ctx.forceBlockIndent = !!doc.comment;
          contentComment = doc.contents.comment;
        }
        const onChompKeep = contentComment ? void 0 : () => chompKeep = true;
        let body = stringify.stringify(doc.contents, ctx, () => contentComment = null, onChompKeep);
        if (contentComment)
          body += stringifyComment.lineComment(body, "", commentString(contentComment));
        if ((body[0] === "|" || body[0] === ">") && lines[lines.length - 1] === "---") {
          lines[lines.length - 1] = `--- ${body}`;
        } else
          lines.push(body);
      } else {
        lines.push(stringify.stringify(doc.contents, ctx));
      }
      if (doc.directives?.docEnd) {
        if (doc.comment) {
          const cs = commentString(doc.comment);
          if (cs.includes("\n")) {
            lines.push("...");
            lines.push(stringifyComment.indentComment(cs, ""));
          } else {
            lines.push(`... ${cs}`);
          }
        } else {
          lines.push("...");
        }
      } else {
        let dc = doc.comment;
        if (dc && chompKeep)
          dc = dc.replace(/^\n+/, "");
        if (dc) {
          if ((!chompKeep || contentComment) && lines[lines.length - 1] !== "")
            lines.push("");
          lines.push(stringifyComment.indentComment(commentString(dc), ""));
        }
      }
      return lines.join("\n") + "\n";
    }
    exports.stringifyDocument = stringifyDocument;
  }
});

// ../node_modules/yaml/dist/doc/Document.js
var require_Document = __commonJS({
  "../node_modules/yaml/dist/doc/Document.js"(exports) {
    "use strict";
    var Alias = require_Alias();
    var Collection = require_Collection();
    var identity = require_identity();
    var Pair = require_Pair();
    var toJS = require_toJS();
    var Schema = require_Schema();
    var stringifyDocument = require_stringifyDocument();
    var anchors = require_anchors();
    var applyReviver = require_applyReviver();
    var createNode = require_createNode();
    var directives = require_directives();
    var Document = class _Document {
      constructor(value, replacer, options) {
        this.commentBefore = null;
        this.comment = null;
        this.errors = [];
        this.warnings = [];
        Object.defineProperty(this, identity.NODE_TYPE, { value: identity.DOC });
        let _replacer = null;
        if (typeof replacer === "function" || Array.isArray(replacer)) {
          _replacer = replacer;
        } else if (options === void 0 && replacer) {
          options = replacer;
          replacer = void 0;
        }
        const opt = Object.assign({
          intAsBigInt: false,
          keepSourceTokens: false,
          logLevel: "warn",
          prettyErrors: true,
          strict: true,
          stringKeys: false,
          uniqueKeys: true,
          version: "1.2"
        }, options);
        this.options = opt;
        let { version } = opt;
        if (options?._directives) {
          this.directives = options._directives.atDocument();
          if (this.directives.yaml.explicit)
            version = this.directives.yaml.version;
        } else
          this.directives = new directives.Directives({ version });
        this.setSchema(version, options);
        this.contents = value === void 0 ? null : this.createNode(value, _replacer, options);
      }
      /**
       * Create a deep copy of this Document and its contents.
       *
       * Custom Node values that inherit from `Object` still refer to their original instances.
       */
      clone() {
        const copy = Object.create(_Document.prototype, {
          [identity.NODE_TYPE]: { value: identity.DOC }
        });
        copy.commentBefore = this.commentBefore;
        copy.comment = this.comment;
        copy.errors = this.errors.slice();
        copy.warnings = this.warnings.slice();
        copy.options = Object.assign({}, this.options);
        if (this.directives)
          copy.directives = this.directives.clone();
        copy.schema = this.schema.clone();
        copy.contents = identity.isNode(this.contents) ? this.contents.clone(copy.schema) : this.contents;
        if (this.range)
          copy.range = this.range.slice();
        return copy;
      }
      /** Adds a value to the document. */
      add(value) {
        if (assertCollection(this.contents))
          this.contents.add(value);
      }
      /** Adds a value to the document. */
      addIn(path2, value) {
        if (assertCollection(this.contents))
          this.contents.addIn(path2, value);
      }
      /**
       * Create a new `Alias` node, ensuring that the target `node` has the required anchor.
       *
       * If `node` already has an anchor, `name` is ignored.
       * Otherwise, the `node.anchor` value will be set to `name`,
       * or if an anchor with that name is already present in the document,
       * `name` will be used as a prefix for a new unique anchor.
       * If `name` is undefined, the generated anchor will use 'a' as a prefix.
       */
      createAlias(node, name) {
        if (!node.anchor) {
          const prev = anchors.anchorNames(this);
          node.anchor = // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
          !name || prev.has(name) ? anchors.findNewAnchor(name || "a", prev) : name;
        }
        return new Alias.Alias(node.anchor);
      }
      createNode(value, replacer, options) {
        let _replacer = void 0;
        if (typeof replacer === "function") {
          value = replacer.call({ "": value }, "", value);
          _replacer = replacer;
        } else if (Array.isArray(replacer)) {
          const keyToStr = (v) => typeof v === "number" || v instanceof String || v instanceof Number;
          const asStr = replacer.filter(keyToStr).map(String);
          if (asStr.length > 0)
            replacer = replacer.concat(asStr);
          _replacer = replacer;
        } else if (options === void 0 && replacer) {
          options = replacer;
          replacer = void 0;
        }
        const { aliasDuplicateObjects, anchorPrefix, flow, keepUndefined, onTagObj, tag } = options ?? {};
        const { onAnchor, setAnchors, sourceObjects } = anchors.createNodeAnchors(
          this,
          // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
          anchorPrefix || "a"
        );
        const ctx = {
          aliasDuplicateObjects: aliasDuplicateObjects ?? true,
          keepUndefined: keepUndefined ?? false,
          onAnchor,
          onTagObj,
          replacer: _replacer,
          schema: this.schema,
          sourceObjects
        };
        const node = createNode.createNode(value, tag, ctx);
        if (flow && identity.isCollection(node))
          node.flow = true;
        setAnchors();
        return node;
      }
      /**
       * Convert a key and a value into a `Pair` using the current schema,
       * recursively wrapping all values as `Scalar` or `Collection` nodes.
       */
      createPair(key, value, options = {}) {
        const k = this.createNode(key, null, options);
        const v = this.createNode(value, null, options);
        return new Pair.Pair(k, v);
      }
      /**
       * Removes a value from the document.
       * @returns `true` if the item was found and removed.
       */
      delete(key) {
        return assertCollection(this.contents) ? this.contents.delete(key) : false;
      }
      /**
       * Removes a value from the document.
       * @returns `true` if the item was found and removed.
       */
      deleteIn(path2) {
        if (Collection.isEmptyPath(path2)) {
          if (this.contents == null)
            return false;
          this.contents = null;
          return true;
        }
        return assertCollection(this.contents) ? this.contents.deleteIn(path2) : false;
      }
      /**
       * Returns item at `key`, or `undefined` if not found. By default unwraps
       * scalar values from their surrounding node; to disable set `keepScalar` to
       * `true` (collections are always returned intact).
       */
      get(key, keepScalar) {
        return identity.isCollection(this.contents) ? this.contents.get(key, keepScalar) : void 0;
      }
      /**
       * Returns item at `path`, or `undefined` if not found. By default unwraps
       * scalar values from their surrounding node; to disable set `keepScalar` to
       * `true` (collections are always returned intact).
       */
      getIn(path2, keepScalar) {
        if (Collection.isEmptyPath(path2))
          return !keepScalar && identity.isScalar(this.contents) ? this.contents.value : this.contents;
        return identity.isCollection(this.contents) ? this.contents.getIn(path2, keepScalar) : void 0;
      }
      /**
       * Checks if the document includes a value with the key `key`.
       */
      has(key) {
        return identity.isCollection(this.contents) ? this.contents.has(key) : false;
      }
      /**
       * Checks if the document includes a value at `path`.
       */
      hasIn(path2) {
        if (Collection.isEmptyPath(path2))
          return this.contents !== void 0;
        return identity.isCollection(this.contents) ? this.contents.hasIn(path2) : false;
      }
      /**
       * Sets a value in this document. For `!!set`, `value` needs to be a
       * boolean to add/remove the item from the set.
       */
      set(key, value) {
        if (this.contents == null) {
          this.contents = Collection.collectionFromPath(this.schema, [key], value);
        } else if (assertCollection(this.contents)) {
          this.contents.set(key, value);
        }
      }
      /**
       * Sets a value in this document. For `!!set`, `value` needs to be a
       * boolean to add/remove the item from the set.
       */
      setIn(path2, value) {
        if (Collection.isEmptyPath(path2)) {
          this.contents = value;
        } else if (this.contents == null) {
          this.contents = Collection.collectionFromPath(this.schema, Array.from(path2), value);
        } else if (assertCollection(this.contents)) {
          this.contents.setIn(path2, value);
        }
      }
      /**
       * Change the YAML version and schema used by the document.
       * A `null` version disables support for directives, explicit tags, anchors, and aliases.
       * It also requires the `schema` option to be given as a `Schema` instance value.
       *
       * Overrides all previously set schema options.
       */
      setSchema(version, options = {}) {
        if (typeof version === "number")
          version = String(version);
        let opt;
        switch (version) {
          case "1.1":
            if (this.directives)
              this.directives.yaml.version = "1.1";
            else
              this.directives = new directives.Directives({ version: "1.1" });
            opt = { resolveKnownTags: false, schema: "yaml-1.1" };
            break;
          case "1.2":
          case "next":
            if (this.directives)
              this.directives.yaml.version = version;
            else
              this.directives = new directives.Directives({ version });
            opt = { resolveKnownTags: true, schema: "core" };
            break;
          case null:
            if (this.directives)
              delete this.directives;
            opt = null;
            break;
          default: {
            const sv = JSON.stringify(version);
            throw new Error(`Expected '1.1', '1.2' or null as first argument, but found: ${sv}`);
          }
        }
        if (options.schema instanceof Object)
          this.schema = options.schema;
        else if (opt)
          this.schema = new Schema.Schema(Object.assign(opt, options));
        else
          throw new Error(`With a null YAML version, the { schema: Schema } option is required`);
      }
      // json & jsonArg are only used from toJSON()
      toJS({ json, jsonArg, mapAsMap, maxAliasCount, onAnchor, reviver } = {}) {
        const ctx = {
          anchors: /* @__PURE__ */ new Map(),
          doc: this,
          keep: !json,
          mapAsMap: mapAsMap === true,
          mapKeyWarned: false,
          maxAliasCount: typeof maxAliasCount === "number" ? maxAliasCount : 100
        };
        const res = toJS.toJS(this.contents, jsonArg ?? "", ctx);
        if (typeof onAnchor === "function")
          for (const { count, res: res2 } of ctx.anchors.values())
            onAnchor(res2, count);
        return typeof reviver === "function" ? applyReviver.applyReviver(reviver, { "": res }, "", res) : res;
      }
      /**
       * A JSON representation of the document `contents`.
       *
       * @param jsonArg Used by `JSON.stringify` to indicate the array index or
       *   property name.
       */
      toJSON(jsonArg, onAnchor) {
        return this.toJS({ json: true, jsonArg, mapAsMap: false, onAnchor });
      }
      /** A YAML representation of the document. */
      toString(options = {}) {
        if (this.errors.length > 0)
          throw new Error("Document with errors cannot be stringified");
        if ("indent" in options && (!Number.isInteger(options.indent) || Number(options.indent) <= 0)) {
          const s = JSON.stringify(options.indent);
          throw new Error(`"indent" option must be a positive integer, not ${s}`);
        }
        return stringifyDocument.stringifyDocument(this, options);
      }
    };
    function assertCollection(contents) {
      if (identity.isCollection(contents))
        return true;
      throw new Error("Expected a YAML collection as document contents");
    }
    exports.Document = Document;
  }
});

// ../node_modules/yaml/dist/errors.js
var require_errors2 = __commonJS({
  "../node_modules/yaml/dist/errors.js"(exports) {
    "use strict";
    var YAMLError = class extends Error {
      constructor(name, pos, code, message) {
        super();
        this.name = name;
        this.code = code;
        this.message = message;
        this.pos = pos;
      }
    };
    var YAMLParseError = class extends YAMLError {
      constructor(pos, code, message) {
        super("YAMLParseError", pos, code, message);
      }
    };
    var YAMLWarning = class extends YAMLError {
      constructor(pos, code, message) {
        super("YAMLWarning", pos, code, message);
      }
    };
    var prettifyError = (src, lc) => (error) => {
      if (error.pos[0] === -1)
        return;
      error.linePos = error.pos.map((pos) => lc.linePos(pos));
      const { line, col } = error.linePos[0];
      error.message += ` at line ${line}, column ${col}`;
      let ci = col - 1;
      let lineStr = src.substring(lc.lineStarts[line - 1], lc.lineStarts[line]).replace(/[\n\r]+$/, "");
      if (ci >= 60 && lineStr.length > 80) {
        const trimStart = Math.min(ci - 39, lineStr.length - 79);
        lineStr = "\u2026" + lineStr.substring(trimStart);
        ci -= trimStart - 1;
      }
      if (lineStr.length > 80)
        lineStr = lineStr.substring(0, 79) + "\u2026";
      if (line > 1 && /^ *$/.test(lineStr.substring(0, ci))) {
        let prev = src.substring(lc.lineStarts[line - 2], lc.lineStarts[line - 1]);
        if (prev.length > 80)
          prev = prev.substring(0, 79) + "\u2026\n";
        lineStr = prev + lineStr;
      }
      if (/[^ ]/.test(lineStr)) {
        let count = 1;
        const end = error.linePos[1];
        if (end?.line === line && end.col > col) {
          count = Math.max(1, Math.min(end.col - col, 80 - ci));
        }
        const pointer = " ".repeat(ci) + "^".repeat(count);
        error.message += `:

${lineStr}
${pointer}
`;
      }
    };
    exports.YAMLError = YAMLError;
    exports.YAMLParseError = YAMLParseError;
    exports.YAMLWarning = YAMLWarning;
    exports.prettifyError = prettifyError;
  }
});

// ../node_modules/yaml/dist/compose/resolve-props.js
var require_resolve_props = __commonJS({
  "../node_modules/yaml/dist/compose/resolve-props.js"(exports) {
    "use strict";
    function resolveProps(tokens, { flow, indicator, next, offset, onError, parentIndent, startOnNewline }) {
      let spaceBefore = false;
      let atNewline = startOnNewline;
      let hasSpace = startOnNewline;
      let comment = "";
      let commentSep = "";
      let hasNewline = false;
      let reqSpace = false;
      let tab = null;
      let anchor = null;
      let tag = null;
      let newlineAfterProp = null;
      let comma = null;
      let found = null;
      let start = null;
      for (const token of tokens) {
        if (reqSpace) {
          if (token.type !== "space" && token.type !== "newline" && token.type !== "comma")
            onError(token.offset, "MISSING_CHAR", "Tags and anchors must be separated from the next token by white space");
          reqSpace = false;
        }
        if (tab) {
          if (atNewline && token.type !== "comment" && token.type !== "newline") {
            onError(tab, "TAB_AS_INDENT", "Tabs are not allowed as indentation");
          }
          tab = null;
        }
        switch (token.type) {
          case "space":
            if (!flow && (indicator !== "doc-start" || next?.type !== "flow-collection") && token.source.includes("	")) {
              tab = token;
            }
            hasSpace = true;
            break;
          case "comment": {
            if (!hasSpace)
              onError(token, "MISSING_CHAR", "Comments must be separated from other tokens by white space characters");
            const cb = token.source.substring(1) || " ";
            if (!comment)
              comment = cb;
            else
              comment += commentSep + cb;
            commentSep = "";
            atNewline = false;
            break;
          }
          case "newline":
            if (atNewline) {
              if (comment)
                comment += token.source;
              else if (!found || indicator !== "seq-item-ind")
                spaceBefore = true;
            } else
              commentSep += token.source;
            atNewline = true;
            hasNewline = true;
            if (anchor || tag)
              newlineAfterProp = token;
            hasSpace = true;
            break;
          case "anchor":
            if (anchor)
              onError(token, "MULTIPLE_ANCHORS", "A node can have at most one anchor");
            if (token.source.endsWith(":"))
              onError(token.offset + token.source.length - 1, "BAD_ALIAS", "Anchor ending in : is ambiguous", true);
            anchor = token;
            start ?? (start = token.offset);
            atNewline = false;
            hasSpace = false;
            reqSpace = true;
            break;
          case "tag": {
            if (tag)
              onError(token, "MULTIPLE_TAGS", "A node can have at most one tag");
            tag = token;
            start ?? (start = token.offset);
            atNewline = false;
            hasSpace = false;
            reqSpace = true;
            break;
          }
          case indicator:
            if (anchor || tag)
              onError(token, "BAD_PROP_ORDER", `Anchors and tags must be after the ${token.source} indicator`);
            if (found)
              onError(token, "UNEXPECTED_TOKEN", `Unexpected ${token.source} in ${flow ?? "collection"}`);
            found = token;
            atNewline = indicator === "seq-item-ind" || indicator === "explicit-key-ind";
            hasSpace = false;
            break;
          case "comma":
            if (flow) {
              if (comma)
                onError(token, "UNEXPECTED_TOKEN", `Unexpected , in ${flow}`);
              comma = token;
              atNewline = false;
              hasSpace = false;
              break;
            }
          // else fallthrough
          default:
            onError(token, "UNEXPECTED_TOKEN", `Unexpected ${token.type} token`);
            atNewline = false;
            hasSpace = false;
        }
      }
      const last = tokens[tokens.length - 1];
      const end = last ? last.offset + last.source.length : offset;
      if (reqSpace && next && next.type !== "space" && next.type !== "newline" && next.type !== "comma" && (next.type !== "scalar" || next.source !== "")) {
        onError(next.offset, "MISSING_CHAR", "Tags and anchors must be separated from the next token by white space");
      }
      if (tab && (atNewline && tab.indent <= parentIndent || next?.type === "block-map" || next?.type === "block-seq"))
        onError(tab, "TAB_AS_INDENT", "Tabs are not allowed as indentation");
      return {
        comma,
        found,
        spaceBefore,
        comment,
        hasNewline,
        anchor,
        tag,
        newlineAfterProp,
        end,
        start: start ?? end
      };
    }
    exports.resolveProps = resolveProps;
  }
});

// ../node_modules/yaml/dist/compose/util-contains-newline.js
var require_util_contains_newline = __commonJS({
  "../node_modules/yaml/dist/compose/util-contains-newline.js"(exports) {
    "use strict";
    function containsNewline(key) {
      if (!key)
        return null;
      switch (key.type) {
        case "alias":
        case "scalar":
        case "double-quoted-scalar":
        case "single-quoted-scalar":
          if (key.source.includes("\n"))
            return true;
          if (key.end) {
            for (const st of key.end)
              if (st.type === "newline")
                return true;
          }
          return false;
        case "flow-collection":
          for (const it of key.items) {
            for (const st of it.start)
              if (st.type === "newline")
                return true;
            if (it.sep) {
              for (const st of it.sep)
                if (st.type === "newline")
                  return true;
            }
            if (containsNewline(it.key) || containsNewline(it.value))
              return true;
          }
          return false;
        default:
          return true;
      }
    }
    exports.containsNewline = containsNewline;
  }
});

// ../node_modules/yaml/dist/compose/util-flow-indent-check.js
var require_util_flow_indent_check = __commonJS({
  "../node_modules/yaml/dist/compose/util-flow-indent-check.js"(exports) {
    "use strict";
    var utilContainsNewline = require_util_contains_newline();
    function flowIndentCheck(indent, fc, onError) {
      if (fc?.type === "flow-collection") {
        const end = fc.end[0];
        if (end.indent === indent && (end.source === "]" || end.source === "}") && utilContainsNewline.containsNewline(fc)) {
          const msg = "Flow end indicator should be more indented than parent";
          onError(end, "BAD_INDENT", msg, true);
        }
      }
    }
    exports.flowIndentCheck = flowIndentCheck;
  }
});

// ../node_modules/yaml/dist/compose/util-map-includes.js
var require_util_map_includes = __commonJS({
  "../node_modules/yaml/dist/compose/util-map-includes.js"(exports) {
    "use strict";
    var identity = require_identity();
    function mapIncludes(ctx, items, search) {
      const { uniqueKeys } = ctx.options;
      if (uniqueKeys === false)
        return false;
      const isEqual = typeof uniqueKeys === "function" ? uniqueKeys : (a, b) => a === b || identity.isScalar(a) && identity.isScalar(b) && a.value === b.value;
      return items.some((pair2) => isEqual(pair2.key, search));
    }
    exports.mapIncludes = mapIncludes;
  }
});

// ../node_modules/yaml/dist/compose/resolve-block-map.js
var require_resolve_block_map = __commonJS({
  "../node_modules/yaml/dist/compose/resolve-block-map.js"(exports) {
    "use strict";
    var Pair = require_Pair();
    var YAMLMap = require_YAMLMap();
    var resolveProps = require_resolve_props();
    var utilContainsNewline = require_util_contains_newline();
    var utilFlowIndentCheck = require_util_flow_indent_check();
    var utilMapIncludes = require_util_map_includes();
    var startColMsg = "All mapping items must start at the same column";
    function resolveBlockMap({ composeNode, composeEmptyNode }, ctx, bm, onError, tag) {
      const NodeClass = tag?.nodeClass ?? YAMLMap.YAMLMap;
      const map = new NodeClass(ctx.schema);
      if (ctx.atRoot)
        ctx.atRoot = false;
      let offset = bm.offset;
      let commentEnd = null;
      for (const collItem of bm.items) {
        const { start, key, sep: sep2, value } = collItem;
        const keyProps = resolveProps.resolveProps(start, {
          indicator: "explicit-key-ind",
          next: key ?? sep2?.[0],
          offset,
          onError,
          parentIndent: bm.indent,
          startOnNewline: true
        });
        const implicitKey = !keyProps.found;
        if (implicitKey) {
          if (key) {
            if (key.type === "block-seq")
              onError(offset, "BLOCK_AS_IMPLICIT_KEY", "A block sequence may not be used as an implicit map key");
            else if ("indent" in key && key.indent !== bm.indent)
              onError(offset, "BAD_INDENT", startColMsg);
          }
          if (!keyProps.anchor && !keyProps.tag && !sep2) {
            commentEnd = keyProps.end;
            if (keyProps.comment) {
              if (map.comment)
                map.comment += "\n" + keyProps.comment;
              else
                map.comment = keyProps.comment;
            }
            continue;
          }
          if (keyProps.newlineAfterProp || utilContainsNewline.containsNewline(key)) {
            onError(key ?? start[start.length - 1], "MULTILINE_IMPLICIT_KEY", "Implicit keys need to be on a single line");
          }
        } else if (keyProps.found?.indent !== bm.indent) {
          onError(offset, "BAD_INDENT", startColMsg);
        }
        ctx.atKey = true;
        const keyStart = keyProps.end;
        const keyNode = key ? composeNode(ctx, key, keyProps, onError) : composeEmptyNode(ctx, keyStart, start, null, keyProps, onError);
        if (ctx.schema.compat)
          utilFlowIndentCheck.flowIndentCheck(bm.indent, key, onError);
        ctx.atKey = false;
        if (utilMapIncludes.mapIncludes(ctx, map.items, keyNode))
          onError(keyStart, "DUPLICATE_KEY", "Map keys must be unique");
        const valueProps = resolveProps.resolveProps(sep2 ?? [], {
          indicator: "map-value-ind",
          next: value,
          offset: keyNode.range[2],
          onError,
          parentIndent: bm.indent,
          startOnNewline: !key || key.type === "block-scalar"
        });
        offset = valueProps.end;
        if (valueProps.found) {
          if (implicitKey) {
            if (value?.type === "block-map" && !valueProps.hasNewline)
              onError(offset, "BLOCK_AS_IMPLICIT_KEY", "Nested mappings are not allowed in compact mappings");
            if (ctx.options.strict && keyProps.start < valueProps.found.offset - 1024)
              onError(keyNode.range, "KEY_OVER_1024_CHARS", "The : indicator must be at most 1024 chars after the start of an implicit block mapping key");
          }
          const valueNode = value ? composeNode(ctx, value, valueProps, onError) : composeEmptyNode(ctx, offset, sep2, null, valueProps, onError);
          if (ctx.schema.compat)
            utilFlowIndentCheck.flowIndentCheck(bm.indent, value, onError);
          offset = valueNode.range[2];
          const pair2 = new Pair.Pair(keyNode, valueNode);
          if (ctx.options.keepSourceTokens)
            pair2.srcToken = collItem;
          map.items.push(pair2);
        } else {
          if (implicitKey)
            onError(keyNode.range, "MISSING_CHAR", "Implicit map keys need to be followed by map values");
          if (valueProps.comment) {
            if (keyNode.comment)
              keyNode.comment += "\n" + valueProps.comment;
            else
              keyNode.comment = valueProps.comment;
          }
          const pair2 = new Pair.Pair(keyNode);
          if (ctx.options.keepSourceTokens)
            pair2.srcToken = collItem;
          map.items.push(pair2);
        }
      }
      if (commentEnd && commentEnd < offset)
        onError(commentEnd, "IMPOSSIBLE", "Map comment with trailing content");
      map.range = [bm.offset, offset, commentEnd ?? offset];
      return map;
    }
    exports.resolveBlockMap = resolveBlockMap;
  }
});

// ../node_modules/yaml/dist/compose/resolve-block-seq.js
var require_resolve_block_seq = __commonJS({
  "../node_modules/yaml/dist/compose/resolve-block-seq.js"(exports) {
    "use strict";
    var YAMLSeq = require_YAMLSeq();
    var resolveProps = require_resolve_props();
    var utilFlowIndentCheck = require_util_flow_indent_check();
    function resolveBlockSeq({ composeNode, composeEmptyNode }, ctx, bs, onError, tag) {
      const NodeClass = tag?.nodeClass ?? YAMLSeq.YAMLSeq;
      const seq = new NodeClass(ctx.schema);
      if (ctx.atRoot)
        ctx.atRoot = false;
      if (ctx.atKey)
        ctx.atKey = false;
      let offset = bs.offset;
      let commentEnd = null;
      for (const { start, value } of bs.items) {
        const props = resolveProps.resolveProps(start, {
          indicator: "seq-item-ind",
          next: value,
          offset,
          onError,
          parentIndent: bs.indent,
          startOnNewline: true
        });
        if (!props.found) {
          if (props.anchor || props.tag || value) {
            if (value?.type === "block-seq")
              onError(props.end, "BAD_INDENT", "All sequence items must start at the same column");
            else
              onError(offset, "MISSING_CHAR", "Sequence item without - indicator");
          } else {
            commentEnd = props.end;
            if (props.comment)
              seq.comment = props.comment;
            continue;
          }
        }
        const node = value ? composeNode(ctx, value, props, onError) : composeEmptyNode(ctx, props.end, start, null, props, onError);
        if (ctx.schema.compat)
          utilFlowIndentCheck.flowIndentCheck(bs.indent, value, onError);
        offset = node.range[2];
        seq.items.push(node);
      }
      seq.range = [bs.offset, offset, commentEnd ?? offset];
      return seq;
    }
    exports.resolveBlockSeq = resolveBlockSeq;
  }
});

// ../node_modules/yaml/dist/compose/resolve-end.js
var require_resolve_end = __commonJS({
  "../node_modules/yaml/dist/compose/resolve-end.js"(exports) {
    "use strict";
    function resolveEnd(end, offset, reqSpace, onError) {
      let comment = "";
      if (end) {
        let hasSpace = false;
        let sep2 = "";
        for (const token of end) {
          const { source, type } = token;
          switch (type) {
            case "space":
              hasSpace = true;
              break;
            case "comment": {
              if (reqSpace && !hasSpace)
                onError(token, "MISSING_CHAR", "Comments must be separated from other tokens by white space characters");
              const cb = source.substring(1) || " ";
              if (!comment)
                comment = cb;
              else
                comment += sep2 + cb;
              sep2 = "";
              break;
            }
            case "newline":
              if (comment)
                sep2 += source;
              hasSpace = true;
              break;
            default:
              onError(token, "UNEXPECTED_TOKEN", `Unexpected ${type} at node end`);
          }
          offset += source.length;
        }
      }
      return { comment, offset };
    }
    exports.resolveEnd = resolveEnd;
  }
});

// ../node_modules/yaml/dist/compose/resolve-flow-collection.js
var require_resolve_flow_collection = __commonJS({
  "../node_modules/yaml/dist/compose/resolve-flow-collection.js"(exports) {
    "use strict";
    var identity = require_identity();
    var Pair = require_Pair();
    var YAMLMap = require_YAMLMap();
    var YAMLSeq = require_YAMLSeq();
    var resolveEnd = require_resolve_end();
    var resolveProps = require_resolve_props();
    var utilContainsNewline = require_util_contains_newline();
    var utilMapIncludes = require_util_map_includes();
    var blockMsg = "Block collections are not allowed within flow collections";
    var isBlock = (token) => token && (token.type === "block-map" || token.type === "block-seq");
    function resolveFlowCollection({ composeNode, composeEmptyNode }, ctx, fc, onError, tag) {
      const isMap = fc.start.source === "{";
      const fcName = isMap ? "flow map" : "flow sequence";
      const NodeClass = tag?.nodeClass ?? (isMap ? YAMLMap.YAMLMap : YAMLSeq.YAMLSeq);
      const coll = new NodeClass(ctx.schema);
      coll.flow = true;
      const atRoot = ctx.atRoot;
      if (atRoot)
        ctx.atRoot = false;
      if (ctx.atKey)
        ctx.atKey = false;
      let offset = fc.offset + fc.start.source.length;
      for (let i = 0; i < fc.items.length; ++i) {
        const collItem = fc.items[i];
        const { start, key, sep: sep2, value } = collItem;
        const props = resolveProps.resolveProps(start, {
          flow: fcName,
          indicator: "explicit-key-ind",
          next: key ?? sep2?.[0],
          offset,
          onError,
          parentIndent: fc.indent,
          startOnNewline: false
        });
        if (!props.found) {
          if (!props.anchor && !props.tag && !sep2 && !value) {
            if (i === 0 && props.comma)
              onError(props.comma, "UNEXPECTED_TOKEN", `Unexpected , in ${fcName}`);
            else if (i < fc.items.length - 1)
              onError(props.start, "UNEXPECTED_TOKEN", `Unexpected empty item in ${fcName}`);
            if (props.comment) {
              if (coll.comment)
                coll.comment += "\n" + props.comment;
              else
                coll.comment = props.comment;
            }
            offset = props.end;
            continue;
          }
          if (!isMap && ctx.options.strict && utilContainsNewline.containsNewline(key))
            onError(
              key,
              // checked by containsNewline()
              "MULTILINE_IMPLICIT_KEY",
              "Implicit keys of flow sequence pairs need to be on a single line"
            );
        }
        if (i === 0) {
          if (props.comma)
            onError(props.comma, "UNEXPECTED_TOKEN", `Unexpected , in ${fcName}`);
        } else {
          if (!props.comma)
            onError(props.start, "MISSING_CHAR", `Missing , between ${fcName} items`);
          if (props.comment) {
            let prevItemComment = "";
            loop: for (const st of start) {
              switch (st.type) {
                case "comma":
                case "space":
                  break;
                case "comment":
                  prevItemComment = st.source.substring(1);
                  break loop;
                default:
                  break loop;
              }
            }
            if (prevItemComment) {
              let prev = coll.items[coll.items.length - 1];
              if (identity.isPair(prev))
                prev = prev.value ?? prev.key;
              if (prev.comment)
                prev.comment += "\n" + prevItemComment;
              else
                prev.comment = prevItemComment;
              props.comment = props.comment.substring(prevItemComment.length + 1);
            }
          }
        }
        if (!isMap && !sep2 && !props.found) {
          const valueNode = value ? composeNode(ctx, value, props, onError) : composeEmptyNode(ctx, props.end, sep2, null, props, onError);
          coll.items.push(valueNode);
          offset = valueNode.range[2];
          if (isBlock(value))
            onError(valueNode.range, "BLOCK_IN_FLOW", blockMsg);
        } else {
          ctx.atKey = true;
          const keyStart = props.end;
          const keyNode = key ? composeNode(ctx, key, props, onError) : composeEmptyNode(ctx, keyStart, start, null, props, onError);
          if (isBlock(key))
            onError(keyNode.range, "BLOCK_IN_FLOW", blockMsg);
          ctx.atKey = false;
          const valueProps = resolveProps.resolveProps(sep2 ?? [], {
            flow: fcName,
            indicator: "map-value-ind",
            next: value,
            offset: keyNode.range[2],
            onError,
            parentIndent: fc.indent,
            startOnNewline: false
          });
          if (valueProps.found) {
            if (!isMap && !props.found && ctx.options.strict) {
              if (sep2)
                for (const st of sep2) {
                  if (st === valueProps.found)
                    break;
                  if (st.type === "newline") {
                    onError(st, "MULTILINE_IMPLICIT_KEY", "Implicit keys of flow sequence pairs need to be on a single line");
                    break;
                  }
                }
              if (props.start < valueProps.found.offset - 1024)
                onError(valueProps.found, "KEY_OVER_1024_CHARS", "The : indicator must be at most 1024 chars after the start of an implicit flow sequence key");
            }
          } else if (value) {
            if ("source" in value && value.source?.[0] === ":")
              onError(value, "MISSING_CHAR", `Missing space after : in ${fcName}`);
            else
              onError(valueProps.start, "MISSING_CHAR", `Missing , or : between ${fcName} items`);
          }
          const valueNode = value ? composeNode(ctx, value, valueProps, onError) : valueProps.found ? composeEmptyNode(ctx, valueProps.end, sep2, null, valueProps, onError) : null;
          if (valueNode) {
            if (isBlock(value))
              onError(valueNode.range, "BLOCK_IN_FLOW", blockMsg);
          } else if (valueProps.comment) {
            if (keyNode.comment)
              keyNode.comment += "\n" + valueProps.comment;
            else
              keyNode.comment = valueProps.comment;
          }
          const pair2 = new Pair.Pair(keyNode, valueNode);
          if (ctx.options.keepSourceTokens)
            pair2.srcToken = collItem;
          if (isMap) {
            const map = coll;
            if (utilMapIncludes.mapIncludes(ctx, map.items, keyNode))
              onError(keyStart, "DUPLICATE_KEY", "Map keys must be unique");
            map.items.push(pair2);
          } else {
            const map = new YAMLMap.YAMLMap(ctx.schema);
            map.flow = true;
            map.items.push(pair2);
            const endRange = (valueNode ?? keyNode).range;
            map.range = [keyNode.range[0], endRange[1], endRange[2]];
            coll.items.push(map);
          }
          offset = valueNode ? valueNode.range[2] : valueProps.end;
        }
      }
      const expectedEnd = isMap ? "}" : "]";
      const [ce, ...ee] = fc.end;
      let cePos = offset;
      if (ce?.source === expectedEnd)
        cePos = ce.offset + ce.source.length;
      else {
        const name = fcName[0].toUpperCase() + fcName.substring(1);
        const msg = atRoot ? `${name} must end with a ${expectedEnd}` : `${name} in block collection must be sufficiently indented and end with a ${expectedEnd}`;
        onError(offset, atRoot ? "MISSING_CHAR" : "BAD_INDENT", msg);
        if (ce && ce.source.length !== 1)
          ee.unshift(ce);
      }
      if (ee.length > 0) {
        const end = resolveEnd.resolveEnd(ee, cePos, ctx.options.strict, onError);
        if (end.comment) {
          if (coll.comment)
            coll.comment += "\n" + end.comment;
          else
            coll.comment = end.comment;
        }
        coll.range = [fc.offset, cePos, end.offset];
      } else {
        coll.range = [fc.offset, cePos, cePos];
      }
      return coll;
    }
    exports.resolveFlowCollection = resolveFlowCollection;
  }
});

// ../node_modules/yaml/dist/compose/compose-collection.js
var require_compose_collection = __commonJS({
  "../node_modules/yaml/dist/compose/compose-collection.js"(exports) {
    "use strict";
    var identity = require_identity();
    var Scalar = require_Scalar();
    var YAMLMap = require_YAMLMap();
    var YAMLSeq = require_YAMLSeq();
    var resolveBlockMap = require_resolve_block_map();
    var resolveBlockSeq = require_resolve_block_seq();
    var resolveFlowCollection = require_resolve_flow_collection();
    function resolveCollection(CN, ctx, token, onError, tagName, tag) {
      const coll = token.type === "block-map" ? resolveBlockMap.resolveBlockMap(CN, ctx, token, onError, tag) : token.type === "block-seq" ? resolveBlockSeq.resolveBlockSeq(CN, ctx, token, onError, tag) : resolveFlowCollection.resolveFlowCollection(CN, ctx, token, onError, tag);
      const Coll = coll.constructor;
      if (tagName === "!" || tagName === Coll.tagName) {
        coll.tag = Coll.tagName;
        return coll;
      }
      if (tagName)
        coll.tag = tagName;
      return coll;
    }
    function composeCollection(CN, ctx, token, props, onError) {
      const tagToken = props.tag;
      const tagName = !tagToken ? null : ctx.directives.tagName(tagToken.source, (msg) => onError(tagToken, "TAG_RESOLVE_FAILED", msg));
      if (token.type === "block-seq") {
        const { anchor, newlineAfterProp: nl } = props;
        const lastProp = anchor && tagToken ? anchor.offset > tagToken.offset ? anchor : tagToken : anchor ?? tagToken;
        if (lastProp && (!nl || nl.offset < lastProp.offset)) {
          const message = "Missing newline after block sequence props";
          onError(lastProp, "MISSING_CHAR", message);
        }
      }
      const expType = token.type === "block-map" ? "map" : token.type === "block-seq" ? "seq" : token.start.source === "{" ? "map" : "seq";
      if (!tagToken || !tagName || tagName === "!" || tagName === YAMLMap.YAMLMap.tagName && expType === "map" || tagName === YAMLSeq.YAMLSeq.tagName && expType === "seq") {
        return resolveCollection(CN, ctx, token, onError, tagName);
      }
      let tag = ctx.schema.tags.find((t) => t.tag === tagName && t.collection === expType);
      if (!tag) {
        const kt = ctx.schema.knownTags[tagName];
        if (kt?.collection === expType) {
          ctx.schema.tags.push(Object.assign({}, kt, { default: false }));
          tag = kt;
        } else {
          if (kt) {
            onError(tagToken, "BAD_COLLECTION_TYPE", `${kt.tag} used for ${expType} collection, but expects ${kt.collection ?? "scalar"}`, true);
          } else {
            onError(tagToken, "TAG_RESOLVE_FAILED", `Unresolved tag: ${tagName}`, true);
          }
          return resolveCollection(CN, ctx, token, onError, tagName);
        }
      }
      const coll = resolveCollection(CN, ctx, token, onError, tagName, tag);
      const res = tag.resolve?.(coll, (msg) => onError(tagToken, "TAG_RESOLVE_FAILED", msg), ctx.options) ?? coll;
      const node = identity.isNode(res) ? res : new Scalar.Scalar(res);
      node.range = coll.range;
      node.tag = tagName;
      if (tag?.format)
        node.format = tag.format;
      return node;
    }
    exports.composeCollection = composeCollection;
  }
});

// ../node_modules/yaml/dist/compose/resolve-block-scalar.js
var require_resolve_block_scalar = __commonJS({
  "../node_modules/yaml/dist/compose/resolve-block-scalar.js"(exports) {
    "use strict";
    var Scalar = require_Scalar();
    function resolveBlockScalar(ctx, scalar, onError) {
      const start = scalar.offset;
      const header = parseBlockScalarHeader(scalar, ctx.options.strict, onError);
      if (!header)
        return { value: "", type: null, comment: "", range: [start, start, start] };
      const type = header.mode === ">" ? Scalar.Scalar.BLOCK_FOLDED : Scalar.Scalar.BLOCK_LITERAL;
      const lines = scalar.source ? splitLines(scalar.source) : [];
      let chompStart = lines.length;
      for (let i = lines.length - 1; i >= 0; --i) {
        const content = lines[i][1];
        if (content === "" || content === "\r")
          chompStart = i;
        else
          break;
      }
      if (chompStart === 0) {
        const value2 = header.chomp === "+" && lines.length > 0 ? "\n".repeat(Math.max(1, lines.length - 1)) : "";
        let end2 = start + header.length;
        if (scalar.source)
          end2 += scalar.source.length;
        return { value: value2, type, comment: header.comment, range: [start, end2, end2] };
      }
      let trimIndent = scalar.indent + header.indent;
      let offset = scalar.offset + header.length;
      let contentStart = 0;
      for (let i = 0; i < chompStart; ++i) {
        const [indent, content] = lines[i];
        if (content === "" || content === "\r") {
          if (header.indent === 0 && indent.length > trimIndent)
            trimIndent = indent.length;
        } else {
          if (indent.length < trimIndent) {
            const message = "Block scalars with more-indented leading empty lines must use an explicit indentation indicator";
            onError(offset + indent.length, "MISSING_CHAR", message);
          }
          if (header.indent === 0)
            trimIndent = indent.length;
          contentStart = i;
          if (trimIndent === 0 && !ctx.atRoot) {
            const message = "Block scalar values in collections must be indented";
            onError(offset, "BAD_INDENT", message);
          }
          break;
        }
        offset += indent.length + content.length + 1;
      }
      for (let i = lines.length - 1; i >= chompStart; --i) {
        if (lines[i][0].length > trimIndent)
          chompStart = i + 1;
      }
      let value = "";
      let sep2 = "";
      let prevMoreIndented = false;
      for (let i = 0; i < contentStart; ++i)
        value += lines[i][0].slice(trimIndent) + "\n";
      for (let i = contentStart; i < chompStart; ++i) {
        let [indent, content] = lines[i];
        offset += indent.length + content.length + 1;
        const crlf = content[content.length - 1] === "\r";
        if (crlf)
          content = content.slice(0, -1);
        if (content && indent.length < trimIndent) {
          const src = header.indent ? "explicit indentation indicator" : "first line";
          const message = `Block scalar lines must not be less indented than their ${src}`;
          onError(offset - content.length - (crlf ? 2 : 1), "BAD_INDENT", message);
          indent = "";
        }
        if (type === Scalar.Scalar.BLOCK_LITERAL) {
          value += sep2 + indent.slice(trimIndent) + content;
          sep2 = "\n";
        } else if (indent.length > trimIndent || content[0] === "	") {
          if (sep2 === " ")
            sep2 = "\n";
          else if (!prevMoreIndented && sep2 === "\n")
            sep2 = "\n\n";
          value += sep2 + indent.slice(trimIndent) + content;
          sep2 = "\n";
          prevMoreIndented = true;
        } else if (content === "") {
          if (sep2 === "\n")
            value += "\n";
          else
            sep2 = "\n";
        } else {
          value += sep2 + content;
          sep2 = " ";
          prevMoreIndented = false;
        }
      }
      switch (header.chomp) {
        case "-":
          break;
        case "+":
          for (let i = chompStart; i < lines.length; ++i)
            value += "\n" + lines[i][0].slice(trimIndent);
          if (value[value.length - 1] !== "\n")
            value += "\n";
          break;
        default:
          value += "\n";
      }
      const end = start + header.length + scalar.source.length;
      return { value, type, comment: header.comment, range: [start, end, end] };
    }
    function parseBlockScalarHeader({ offset, props }, strict, onError) {
      if (props[0].type !== "block-scalar-header") {
        onError(props[0], "IMPOSSIBLE", "Block scalar header not found");
        return null;
      }
      const { source } = props[0];
      const mode = source[0];
      let indent = 0;
      let chomp = "";
      let error = -1;
      for (let i = 1; i < source.length; ++i) {
        const ch = source[i];
        if (!chomp && (ch === "-" || ch === "+"))
          chomp = ch;
        else {
          const n = Number(ch);
          if (!indent && n)
            indent = n;
          else if (error === -1)
            error = offset + i;
        }
      }
      if (error !== -1)
        onError(error, "UNEXPECTED_TOKEN", `Block scalar header includes extra characters: ${source}`);
      let hasSpace = false;
      let comment = "";
      let length = source.length;
      for (let i = 1; i < props.length; ++i) {
        const token = props[i];
        switch (token.type) {
          case "space":
            hasSpace = true;
          // fallthrough
          case "newline":
            length += token.source.length;
            break;
          case "comment":
            if (strict && !hasSpace) {
              const message = "Comments must be separated from other tokens by white space characters";
              onError(token, "MISSING_CHAR", message);
            }
            length += token.source.length;
            comment = token.source.substring(1);
            break;
          case "error":
            onError(token, "UNEXPECTED_TOKEN", token.message);
            length += token.source.length;
            break;
          /* istanbul ignore next should not happen */
          default: {
            const message = `Unexpected token in block scalar header: ${token.type}`;
            onError(token, "UNEXPECTED_TOKEN", message);
            const ts = token.source;
            if (ts && typeof ts === "string")
              length += ts.length;
          }
        }
      }
      return { mode, indent, chomp, comment, length };
    }
    function splitLines(source) {
      const split = source.split(/\n( *)/);
      const first = split[0];
      const m = first.match(/^( *)/);
      const line0 = m?.[1] ? [m[1], first.slice(m[1].length)] : ["", first];
      const lines = [line0];
      for (let i = 1; i < split.length; i += 2)
        lines.push([split[i], split[i + 1]]);
      return lines;
    }
    exports.resolveBlockScalar = resolveBlockScalar;
  }
});

// ../node_modules/yaml/dist/compose/resolve-flow-scalar.js
var require_resolve_flow_scalar = __commonJS({
  "../node_modules/yaml/dist/compose/resolve-flow-scalar.js"(exports) {
    "use strict";
    var Scalar = require_Scalar();
    var resolveEnd = require_resolve_end();
    function resolveFlowScalar(scalar, strict, onError) {
      const { offset, type, source, end } = scalar;
      let _type;
      let value;
      const _onError = (rel, code, msg) => onError(offset + rel, code, msg);
      switch (type) {
        case "scalar":
          _type = Scalar.Scalar.PLAIN;
          value = plainValue(source, _onError);
          break;
        case "single-quoted-scalar":
          _type = Scalar.Scalar.QUOTE_SINGLE;
          value = singleQuotedValue(source, _onError);
          break;
        case "double-quoted-scalar":
          _type = Scalar.Scalar.QUOTE_DOUBLE;
          value = doubleQuotedValue(source, _onError);
          break;
        /* istanbul ignore next should not happen */
        default:
          onError(scalar, "UNEXPECTED_TOKEN", `Expected a flow scalar value, but found: ${type}`);
          return {
            value: "",
            type: null,
            comment: "",
            range: [offset, offset + source.length, offset + source.length]
          };
      }
      const valueEnd = offset + source.length;
      const re = resolveEnd.resolveEnd(end, valueEnd, strict, onError);
      return {
        value,
        type: _type,
        comment: re.comment,
        range: [offset, valueEnd, re.offset]
      };
    }
    function plainValue(source, onError) {
      let badChar = "";
      switch (source[0]) {
        /* istanbul ignore next should not happen */
        case "	":
          badChar = "a tab character";
          break;
        case ",":
          badChar = "flow indicator character ,";
          break;
        case "%":
          badChar = "directive indicator character %";
          break;
        case "|":
        case ">": {
          badChar = `block scalar indicator ${source[0]}`;
          break;
        }
        case "@":
        case "`": {
          badChar = `reserved character ${source[0]}`;
          break;
        }
      }
      if (badChar)
        onError(0, "BAD_SCALAR_START", `Plain value cannot start with ${badChar}`);
      return unfoldLines(source);
    }
    function singleQuotedValue(source, onError) {
      if (source[source.length - 1] !== "'" || source.length === 1)
        onError(source.length, "MISSING_CHAR", "Missing closing 'quote");
      return unfoldLines(source.slice(1, -1)).replace(/''/g, "'");
    }
    function unfoldLines(source) {
      const line = /(.*?)\r?\n/sy;
      let match2 = line.exec(source);
      if (!match2)
        return source;
      let trimEnd, trimBoth;
      try {
        trimEnd = new RegExp("(?<![ 	])[ 	]+$");
        trimBoth = new RegExp("^[ 	]+|(?<![ 	])[ 	]+$", "g");
      } catch {
        trimEnd = /[ \t]+$/;
        trimBoth = /^[ \t]+|[ \t]+$/g;
      }
      let res = match2[1].replace(trimEnd, "");
      let sep2 = " ";
      let pos = line.lastIndex;
      while (match2 = line.exec(source)) {
        const lm = match2[1].replace(trimBoth, "");
        if (lm === "") {
          if (sep2 === "\n")
            res += sep2;
          else
            sep2 = "\n";
        } else {
          res += sep2 + lm;
          sep2 = " ";
        }
        pos = line.lastIndex;
      }
      const last = /[ \t]*(.*)/sy;
      last.lastIndex = pos;
      match2 = last.exec(source);
      return res + sep2 + (match2?.[1] ?? "");
    }
    function doubleQuotedValue(source, onError) {
      let res = "";
      for (let i = 1; i < source.length - 1; ++i) {
        const ch = source[i];
        if (ch === "\r" && source[i + 1] === "\n")
          continue;
        if (ch === "\n") {
          const { fold, offset } = foldNewline(source, i);
          res += fold;
          i = offset;
        } else if (ch === "\\") {
          let next = source[++i];
          const cc = escapeCodes[next];
          if (cc)
            res += cc;
          else if (next === "\n") {
            next = source[i + 1];
            while (next === " " || next === "	")
              next = source[++i + 1];
          } else if (next === "\r" && source[i + 1] === "\n") {
            next = source[++i + 1];
            while (next === " " || next === "	")
              next = source[++i + 1];
          } else if (next === "x" || next === "u" || next === "U") {
            const length = next === "x" ? 2 : next === "u" ? 4 : 8;
            res += parseCharCode(source, i + 1, length, onError);
            i += length;
          } else {
            const raw = source.substr(i - 1, 2);
            onError(i - 1, "BAD_DQ_ESCAPE", `Invalid escape sequence ${raw}`);
            res += raw;
          }
        } else if (ch === " " || ch === "	") {
          const wsStart = i;
          let next = source[i + 1];
          while (next === " " || next === "	")
            next = source[++i + 1];
          if (next !== "\n" && !(next === "\r" && source[i + 2] === "\n"))
            res += i > wsStart ? source.slice(wsStart, i + 1) : ch;
        } else {
          res += ch;
        }
      }
      if (source[source.length - 1] !== '"' || source.length === 1)
        onError(source.length, "MISSING_CHAR", 'Missing closing "quote');
      return res;
    }
    function foldNewline(source, offset) {
      let fold = "";
      let ch = source[offset + 1];
      while (ch === " " || ch === "	" || ch === "\n" || ch === "\r") {
        if (ch === "\r" && source[offset + 2] !== "\n")
          break;
        if (ch === "\n")
          fold += "\n";
        offset += 1;
        ch = source[offset + 1];
      }
      if (!fold)
        fold = " ";
      return { fold, offset };
    }
    var escapeCodes = {
      "0": "\0",
      // null character
      a: "\x07",
      // bell character
      b: "\b",
      // backspace
      e: "\x1B",
      // escape character
      f: "\f",
      // form feed
      n: "\n",
      // line feed
      r: "\r",
      // carriage return
      t: "	",
      // horizontal tab
      v: "\v",
      // vertical tab
      N: "\x85",
      // Unicode next line
      _: "\xA0",
      // Unicode non-breaking space
      L: "\u2028",
      // Unicode line separator
      P: "\u2029",
      // Unicode paragraph separator
      " ": " ",
      '"': '"',
      "/": "/",
      "\\": "\\",
      "	": "	"
    };
    function parseCharCode(source, offset, length, onError) {
      const cc = source.substr(offset, length);
      const ok = cc.length === length && /^[0-9a-fA-F]+$/.test(cc);
      const code = ok ? parseInt(cc, 16) : NaN;
      try {
        return String.fromCodePoint(code);
      } catch {
        const raw = source.substr(offset - 2, length + 2);
        onError(offset - 2, "BAD_DQ_ESCAPE", `Invalid escape sequence ${raw}`);
        return raw;
      }
    }
    exports.resolveFlowScalar = resolveFlowScalar;
  }
});

// ../node_modules/yaml/dist/compose/compose-scalar.js
var require_compose_scalar = __commonJS({
  "../node_modules/yaml/dist/compose/compose-scalar.js"(exports) {
    "use strict";
    var identity = require_identity();
    var Scalar = require_Scalar();
    var resolveBlockScalar = require_resolve_block_scalar();
    var resolveFlowScalar = require_resolve_flow_scalar();
    function composeScalar(ctx, token, tagToken, onError) {
      const { value, type, comment, range: range2 } = token.type === "block-scalar" ? resolveBlockScalar.resolveBlockScalar(ctx, token, onError) : resolveFlowScalar.resolveFlowScalar(token, ctx.options.strict, onError);
      const tagName = tagToken ? ctx.directives.tagName(tagToken.source, (msg) => onError(tagToken, "TAG_RESOLVE_FAILED", msg)) : null;
      let tag;
      if (ctx.options.stringKeys && ctx.atKey) {
        tag = ctx.schema[identity.SCALAR];
      } else if (tagName)
        tag = findScalarTagByName(ctx.schema, value, tagName, tagToken, onError);
      else if (token.type === "scalar")
        tag = findScalarTagByTest(ctx, value, token, onError);
      else
        tag = ctx.schema[identity.SCALAR];
      let scalar;
      try {
        const res = tag.resolve(value, (msg) => onError(tagToken ?? token, "TAG_RESOLVE_FAILED", msg), ctx.options);
        scalar = identity.isScalar(res) ? res : new Scalar.Scalar(res);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        onError(tagToken ?? token, "TAG_RESOLVE_FAILED", msg);
        scalar = new Scalar.Scalar(value);
      }
      scalar.range = range2;
      scalar.source = value;
      if (type)
        scalar.type = type;
      if (tagName)
        scalar.tag = tagName;
      if (tag.format)
        scalar.format = tag.format;
      if (comment)
        scalar.comment = comment;
      return scalar;
    }
    function findScalarTagByName(schema, value, tagName, tagToken, onError) {
      if (tagName === "!")
        return schema[identity.SCALAR];
      const matchWithTest = [];
      for (const tag of schema.tags) {
        if (!tag.collection && tag.tag === tagName) {
          if (tag.default && tag.test)
            matchWithTest.push(tag);
          else
            return tag;
        }
      }
      for (const tag of matchWithTest)
        if (tag.test?.test(value))
          return tag;
      const kt = schema.knownTags[tagName];
      if (kt && !kt.collection) {
        schema.tags.push(Object.assign({}, kt, { default: false, test: void 0 }));
        return kt;
      }
      onError(tagToken, "TAG_RESOLVE_FAILED", `Unresolved tag: ${tagName}`, tagName !== "tag:yaml.org,2002:str");
      return schema[identity.SCALAR];
    }
    function findScalarTagByTest({ atKey, directives, schema }, value, token, onError) {
      const tag = schema.tags.find((tag2) => (tag2.default === true || atKey && tag2.default === "key") && tag2.test?.test(value)) || schema[identity.SCALAR];
      if (schema.compat) {
        const compat = schema.compat.find((tag2) => tag2.default && tag2.test?.test(value)) ?? schema[identity.SCALAR];
        if (tag.tag !== compat.tag) {
          const ts = directives.tagString(tag.tag);
          const cs = directives.tagString(compat.tag);
          const msg = `Value may be parsed as either ${ts} or ${cs}`;
          onError(token, "TAG_RESOLVE_FAILED", msg, true);
        }
      }
      return tag;
    }
    exports.composeScalar = composeScalar;
  }
});

// ../node_modules/yaml/dist/compose/util-empty-scalar-position.js
var require_util_empty_scalar_position = __commonJS({
  "../node_modules/yaml/dist/compose/util-empty-scalar-position.js"(exports) {
    "use strict";
    function emptyScalarPosition(offset, before, pos) {
      if (before) {
        pos ?? (pos = before.length);
        for (let i = pos - 1; i >= 0; --i) {
          let st = before[i];
          switch (st.type) {
            case "space":
            case "comment":
            case "newline":
              offset -= st.source.length;
              continue;
          }
          st = before[++i];
          while (st?.type === "space") {
            offset += st.source.length;
            st = before[++i];
          }
          break;
        }
      }
      return offset;
    }
    exports.emptyScalarPosition = emptyScalarPosition;
  }
});

// ../node_modules/yaml/dist/compose/compose-node.js
var require_compose_node = __commonJS({
  "../node_modules/yaml/dist/compose/compose-node.js"(exports) {
    "use strict";
    var Alias = require_Alias();
    var identity = require_identity();
    var composeCollection = require_compose_collection();
    var composeScalar = require_compose_scalar();
    var resolveEnd = require_resolve_end();
    var utilEmptyScalarPosition = require_util_empty_scalar_position();
    var CN = { composeNode, composeEmptyNode };
    function composeNode(ctx, token, props, onError) {
      const atKey = ctx.atKey;
      const { spaceBefore, comment, anchor, tag } = props;
      let node;
      let isSrcToken = true;
      switch (token.type) {
        case "alias":
          node = composeAlias(ctx, token, onError);
          if (anchor || tag)
            onError(token, "ALIAS_PROPS", "An alias node must not specify any properties");
          break;
        case "scalar":
        case "single-quoted-scalar":
        case "double-quoted-scalar":
        case "block-scalar":
          node = composeScalar.composeScalar(ctx, token, tag, onError);
          if (anchor)
            node.anchor = anchor.source.substring(1);
          break;
        case "block-map":
        case "block-seq":
        case "flow-collection":
          try {
            node = composeCollection.composeCollection(CN, ctx, token, props, onError);
            if (anchor)
              node.anchor = anchor.source.substring(1);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            onError(token, "RESOURCE_EXHAUSTION", message);
          }
          break;
        default: {
          const message = token.type === "error" ? token.message : `Unsupported token (type: ${token.type})`;
          onError(token, "UNEXPECTED_TOKEN", message);
          isSrcToken = false;
        }
      }
      node ?? (node = composeEmptyNode(ctx, token.offset, void 0, null, props, onError));
      if (anchor && node.anchor === "")
        onError(anchor, "BAD_ALIAS", "Anchor cannot be an empty string");
      if (atKey && ctx.options.stringKeys && (!identity.isScalar(node) || typeof node.value !== "string" || node.tag && node.tag !== "tag:yaml.org,2002:str")) {
        const msg = "With stringKeys, all keys must be strings";
        onError(tag ?? token, "NON_STRING_KEY", msg);
      }
      if (spaceBefore)
        node.spaceBefore = true;
      if (comment) {
        if (token.type === "scalar" && token.source === "")
          node.comment = comment;
        else
          node.commentBefore = comment;
      }
      if (ctx.options.keepSourceTokens && isSrcToken)
        node.srcToken = token;
      return node;
    }
    function composeEmptyNode(ctx, offset, before, pos, { spaceBefore, comment, anchor, tag, end }, onError) {
      const token = {
        type: "scalar",
        offset: utilEmptyScalarPosition.emptyScalarPosition(offset, before, pos),
        indent: -1,
        source: ""
      };
      const node = composeScalar.composeScalar(ctx, token, tag, onError);
      if (anchor) {
        node.anchor = anchor.source.substring(1);
        if (node.anchor === "")
          onError(anchor, "BAD_ALIAS", "Anchor cannot be an empty string");
      }
      if (spaceBefore)
        node.spaceBefore = true;
      if (comment) {
        node.comment = comment;
        node.range[2] = end;
      }
      return node;
    }
    function composeAlias({ options }, { offset, source, end }, onError) {
      const alias = new Alias.Alias(source.substring(1));
      if (alias.source === "")
        onError(offset, "BAD_ALIAS", "Alias cannot be an empty string");
      if (alias.source.endsWith(":"))
        onError(offset + source.length - 1, "BAD_ALIAS", "Alias ending in : is ambiguous", true);
      const valueEnd = offset + source.length;
      const re = resolveEnd.resolveEnd(end, valueEnd, options.strict, onError);
      alias.range = [offset, valueEnd, re.offset];
      if (re.comment)
        alias.comment = re.comment;
      return alias;
    }
    exports.composeEmptyNode = composeEmptyNode;
    exports.composeNode = composeNode;
  }
});

// ../node_modules/yaml/dist/compose/compose-doc.js
var require_compose_doc = __commonJS({
  "../node_modules/yaml/dist/compose/compose-doc.js"(exports) {
    "use strict";
    var Document = require_Document();
    var composeNode = require_compose_node();
    var resolveEnd = require_resolve_end();
    var resolveProps = require_resolve_props();
    function composeDoc(options, directives, { offset, start, value, end }, onError) {
      const opts = Object.assign({ _directives: directives }, options);
      const doc = new Document.Document(void 0, opts);
      const ctx = {
        atKey: false,
        atRoot: true,
        directives: doc.directives,
        options: doc.options,
        schema: doc.schema
      };
      const props = resolveProps.resolveProps(start, {
        indicator: "doc-start",
        next: value ?? end?.[0],
        offset,
        onError,
        parentIndent: 0,
        startOnNewline: true
      });
      if (props.found) {
        doc.directives.docStart = true;
        if (value && (value.type === "block-map" || value.type === "block-seq") && !props.hasNewline)
          onError(props.end, "MISSING_CHAR", "Block collection cannot start on same line with directives-end marker");
      }
      doc.contents = value ? composeNode.composeNode(ctx, value, props, onError) : composeNode.composeEmptyNode(ctx, props.end, start, null, props, onError);
      const contentEnd = doc.contents.range[2];
      const re = resolveEnd.resolveEnd(end, contentEnd, false, onError);
      if (re.comment)
        doc.comment = re.comment;
      doc.range = [offset, contentEnd, re.offset];
      return doc;
    }
    exports.composeDoc = composeDoc;
  }
});

// ../node_modules/yaml/dist/compose/composer.js
var require_composer = __commonJS({
  "../node_modules/yaml/dist/compose/composer.js"(exports) {
    "use strict";
    var node_process = __require("process");
    var directives = require_directives();
    var Document = require_Document();
    var errors = require_errors2();
    var identity = require_identity();
    var composeDoc = require_compose_doc();
    var resolveEnd = require_resolve_end();
    function getErrorPos(src) {
      if (typeof src === "number")
        return [src, src + 1];
      if (Array.isArray(src))
        return src.length === 2 ? src : [src[0], src[1]];
      const { offset, source } = src;
      return [offset, offset + (typeof source === "string" ? source.length : 1)];
    }
    function parsePrelude(prelude) {
      let comment = "";
      let atComment = false;
      let afterEmptyLine = false;
      for (let i = 0; i < prelude.length; ++i) {
        const source = prelude[i];
        switch (source[0]) {
          case "#":
            comment += (comment === "" ? "" : afterEmptyLine ? "\n\n" : "\n") + (source.substring(1) || " ");
            atComment = true;
            afterEmptyLine = false;
            break;
          case "%":
            if (prelude[i + 1]?.[0] !== "#")
              i += 1;
            atComment = false;
            break;
          default:
            if (!atComment)
              afterEmptyLine = true;
            atComment = false;
        }
      }
      return { comment, afterEmptyLine };
    }
    var Composer = class {
      constructor(options = {}) {
        this.doc = null;
        this.atDirectives = false;
        this.prelude = [];
        this.errors = [];
        this.warnings = [];
        this.onError = (source, code, message, warning) => {
          const pos = getErrorPos(source);
          if (warning)
            this.warnings.push(new errors.YAMLWarning(pos, code, message));
          else
            this.errors.push(new errors.YAMLParseError(pos, code, message));
        };
        this.directives = new directives.Directives({ version: options.version || "1.2" });
        this.options = options;
      }
      decorate(doc, afterDoc) {
        const { comment, afterEmptyLine } = parsePrelude(this.prelude);
        if (comment) {
          const dc = doc.contents;
          if (afterDoc) {
            doc.comment = doc.comment ? `${doc.comment}
${comment}` : comment;
          } else if (afterEmptyLine || doc.directives.docStart || !dc) {
            doc.commentBefore = comment;
          } else if (identity.isCollection(dc) && !dc.flow && dc.items.length > 0) {
            let it = dc.items[0];
            if (identity.isPair(it))
              it = it.key;
            const cb = it.commentBefore;
            it.commentBefore = cb ? `${comment}
${cb}` : comment;
          } else {
            const cb = dc.commentBefore;
            dc.commentBefore = cb ? `${comment}
${cb}` : comment;
          }
        }
        if (afterDoc) {
          for (let i = 0; i < this.errors.length; ++i)
            doc.errors.push(this.errors[i]);
          for (let i = 0; i < this.warnings.length; ++i)
            doc.warnings.push(this.warnings[i]);
        } else {
          doc.errors = this.errors;
          doc.warnings = this.warnings;
        }
        this.prelude = [];
        this.errors = [];
        this.warnings = [];
      }
      /**
       * Current stream status information.
       *
       * Mostly useful at the end of input for an empty stream.
       */
      streamInfo() {
        return {
          comment: parsePrelude(this.prelude).comment,
          directives: this.directives,
          errors: this.errors,
          warnings: this.warnings
        };
      }
      /**
       * Compose tokens into documents.
       *
       * @param forceDoc - If the stream contains no document, still emit a final document including any comments and directives that would be applied to a subsequent document.
       * @param endOffset - Should be set if `forceDoc` is also set, to set the document range end and to indicate errors correctly.
       */
      *compose(tokens, forceDoc = false, endOffset = -1) {
        for (const token of tokens)
          yield* this.next(token);
        yield* this.end(forceDoc, endOffset);
      }
      /** Advance the composer by one CST token. */
      *next(token) {
        if (node_process.env.LOG_STREAM)
          console.dir(token, { depth: null });
        switch (token.type) {
          case "directive":
            this.directives.add(token.source, (offset, message, warning) => {
              const pos = getErrorPos(token);
              pos[0] += offset;
              this.onError(pos, "BAD_DIRECTIVE", message, warning);
            });
            this.prelude.push(token.source);
            this.atDirectives = true;
            break;
          case "document": {
            const doc = composeDoc.composeDoc(this.options, this.directives, token, this.onError);
            if (this.atDirectives && !doc.directives.docStart)
              this.onError(token, "MISSING_CHAR", "Missing directives-end/doc-start indicator line");
            this.decorate(doc, false);
            if (this.doc)
              yield this.doc;
            this.doc = doc;
            this.atDirectives = false;
            break;
          }
          case "byte-order-mark":
          case "space":
            break;
          case "comment":
          case "newline":
            this.prelude.push(token.source);
            break;
          case "error": {
            const msg = token.source ? `${token.message}: ${JSON.stringify(token.source)}` : token.message;
            const error = new errors.YAMLParseError(getErrorPos(token), "UNEXPECTED_TOKEN", msg);
            if (this.atDirectives || !this.doc)
              this.errors.push(error);
            else
              this.doc.errors.push(error);
            break;
          }
          case "doc-end": {
            if (!this.doc) {
              const msg = "Unexpected doc-end without preceding document";
              this.errors.push(new errors.YAMLParseError(getErrorPos(token), "UNEXPECTED_TOKEN", msg));
              break;
            }
            this.doc.directives.docEnd = true;
            const end = resolveEnd.resolveEnd(token.end, token.offset + token.source.length, this.doc.options.strict, this.onError);
            this.decorate(this.doc, true);
            if (end.comment) {
              const dc = this.doc.comment;
              this.doc.comment = dc ? `${dc}
${end.comment}` : end.comment;
            }
            this.doc.range[2] = end.offset;
            break;
          }
          default:
            this.errors.push(new errors.YAMLParseError(getErrorPos(token), "UNEXPECTED_TOKEN", `Unsupported token ${token.type}`));
        }
      }
      /**
       * Call at end of input to yield any remaining document.
       *
       * @param forceDoc - If the stream contains no document, still emit a final document including any comments and directives that would be applied to a subsequent document.
       * @param endOffset - Should be set if `forceDoc` is also set, to set the document range end and to indicate errors correctly.
       */
      *end(forceDoc = false, endOffset = -1) {
        if (this.doc) {
          this.decorate(this.doc, true);
          yield this.doc;
          this.doc = null;
        } else if (forceDoc) {
          const opts = Object.assign({ _directives: this.directives }, this.options);
          const doc = new Document.Document(void 0, opts);
          if (this.atDirectives)
            this.onError(endOffset, "MISSING_CHAR", "Missing directives-end indicator line");
          doc.range = [0, endOffset, endOffset];
          this.decorate(doc, false);
          yield doc;
        }
      }
    };
    exports.Composer = Composer;
  }
});

// ../node_modules/yaml/dist/parse/cst-scalar.js
var require_cst_scalar = __commonJS({
  "../node_modules/yaml/dist/parse/cst-scalar.js"(exports) {
    "use strict";
    var resolveBlockScalar = require_resolve_block_scalar();
    var resolveFlowScalar = require_resolve_flow_scalar();
    var errors = require_errors2();
    var stringifyString = require_stringifyString();
    function resolveAsScalar(token, strict = true, onError) {
      if (token) {
        const _onError = (pos, code, message) => {
          const offset = typeof pos === "number" ? pos : Array.isArray(pos) ? pos[0] : pos.offset;
          if (onError)
            onError(offset, code, message);
          else
            throw new errors.YAMLParseError([offset, offset + 1], code, message);
        };
        switch (token.type) {
          case "scalar":
          case "single-quoted-scalar":
          case "double-quoted-scalar":
            return resolveFlowScalar.resolveFlowScalar(token, strict, _onError);
          case "block-scalar":
            return resolveBlockScalar.resolveBlockScalar({ options: { strict } }, token, _onError);
        }
      }
      return null;
    }
    function createScalarToken(value, context) {
      const { implicitKey = false, indent, inFlow = false, offset = -1, type = "PLAIN" } = context;
      const source = stringifyString.stringifyString({ type, value }, {
        implicitKey,
        indent: indent > 0 ? " ".repeat(indent) : "",
        inFlow,
        options: { blockQuote: true, lineWidth: -1 }
      });
      const end = context.end ?? [
        { type: "newline", offset: -1, indent, source: "\n" }
      ];
      switch (source[0]) {
        case "|":
        case ">": {
          const he = source.indexOf("\n");
          const head = source.substring(0, he);
          const body = source.substring(he + 1) + "\n";
          const props = [
            { type: "block-scalar-header", offset, indent, source: head }
          ];
          if (!addEndtoBlockProps(props, end))
            props.push({ type: "newline", offset: -1, indent, source: "\n" });
          return { type: "block-scalar", offset, indent, props, source: body };
        }
        case '"':
          return { type: "double-quoted-scalar", offset, indent, source, end };
        case "'":
          return { type: "single-quoted-scalar", offset, indent, source, end };
        default:
          return { type: "scalar", offset, indent, source, end };
      }
    }
    function setScalarValue(token, value, context = {}) {
      let { afterKey = false, implicitKey = false, inFlow = false, type } = context;
      let indent = "indent" in token ? token.indent : null;
      if (afterKey && typeof indent === "number")
        indent += 2;
      if (!type)
        switch (token.type) {
          case "single-quoted-scalar":
            type = "QUOTE_SINGLE";
            break;
          case "double-quoted-scalar":
            type = "QUOTE_DOUBLE";
            break;
          case "block-scalar": {
            const header = token.props[0];
            if (header.type !== "block-scalar-header")
              throw new Error("Invalid block scalar header");
            type = header.source[0] === ">" ? "BLOCK_FOLDED" : "BLOCK_LITERAL";
            break;
          }
          default:
            type = "PLAIN";
        }
      const source = stringifyString.stringifyString({ type, value }, {
        implicitKey: implicitKey || indent === null,
        indent: indent !== null && indent > 0 ? " ".repeat(indent) : "",
        inFlow,
        options: { blockQuote: true, lineWidth: -1 }
      });
      switch (source[0]) {
        case "|":
        case ">":
          setBlockScalarValue(token, source);
          break;
        case '"':
          setFlowScalarValue(token, source, "double-quoted-scalar");
          break;
        case "'":
          setFlowScalarValue(token, source, "single-quoted-scalar");
          break;
        default:
          setFlowScalarValue(token, source, "scalar");
      }
    }
    function setBlockScalarValue(token, source) {
      const he = source.indexOf("\n");
      const head = source.substring(0, he);
      const body = source.substring(he + 1) + "\n";
      if (token.type === "block-scalar") {
        const header = token.props[0];
        if (header.type !== "block-scalar-header")
          throw new Error("Invalid block scalar header");
        header.source = head;
        token.source = body;
      } else {
        const { offset } = token;
        const indent = "indent" in token ? token.indent : -1;
        const props = [
          { type: "block-scalar-header", offset, indent, source: head }
        ];
        if (!addEndtoBlockProps(props, "end" in token ? token.end : void 0))
          props.push({ type: "newline", offset: -1, indent, source: "\n" });
        for (const key of Object.keys(token))
          if (key !== "type" && key !== "offset")
            delete token[key];
        Object.assign(token, { type: "block-scalar", indent, props, source: body });
      }
    }
    function addEndtoBlockProps(props, end) {
      if (end)
        for (const st of end)
          switch (st.type) {
            case "space":
            case "comment":
              props.push(st);
              break;
            case "newline":
              props.push(st);
              return true;
          }
      return false;
    }
    function setFlowScalarValue(token, source, type) {
      switch (token.type) {
        case "scalar":
        case "double-quoted-scalar":
        case "single-quoted-scalar":
          token.type = type;
          token.source = source;
          break;
        case "block-scalar": {
          const end = token.props.slice(1);
          let oa = source.length;
          if (token.props[0].type === "block-scalar-header")
            oa -= token.props[0].source.length;
          for (const tok of end)
            tok.offset += oa;
          delete token.props;
          Object.assign(token, { type, source, end });
          break;
        }
        case "block-map":
        case "block-seq": {
          const offset = token.offset + source.length;
          const nl = { type: "newline", offset, indent: token.indent, source: "\n" };
          delete token.items;
          Object.assign(token, { type, source, end: [nl] });
          break;
        }
        default: {
          const indent = "indent" in token ? token.indent : -1;
          const end = "end" in token && Array.isArray(token.end) ? token.end.filter((st) => st.type === "space" || st.type === "comment" || st.type === "newline") : [];
          for (const key of Object.keys(token))
            if (key !== "type" && key !== "offset")
              delete token[key];
          Object.assign(token, { type, indent, source, end });
        }
      }
    }
    exports.createScalarToken = createScalarToken;
    exports.resolveAsScalar = resolveAsScalar;
    exports.setScalarValue = setScalarValue;
  }
});

// ../node_modules/yaml/dist/parse/cst-stringify.js
var require_cst_stringify = __commonJS({
  "../node_modules/yaml/dist/parse/cst-stringify.js"(exports) {
    "use strict";
    var stringify = (cst) => "type" in cst ? stringifyToken(cst) : stringifyItem(cst);
    function stringifyToken(token) {
      switch (token.type) {
        case "block-scalar": {
          let res = "";
          for (const tok of token.props)
            res += stringifyToken(tok);
          return res + token.source;
        }
        case "block-map":
        case "block-seq": {
          let res = "";
          for (const item of token.items)
            res += stringifyItem(item);
          return res;
        }
        case "flow-collection": {
          let res = token.start.source;
          for (const item of token.items)
            res += stringifyItem(item);
          for (const st of token.end)
            res += st.source;
          return res;
        }
        case "document": {
          let res = stringifyItem(token);
          if (token.end)
            for (const st of token.end)
              res += st.source;
          return res;
        }
        default: {
          let res = token.source;
          if ("end" in token && token.end)
            for (const st of token.end)
              res += st.source;
          return res;
        }
      }
    }
    function stringifyItem({ start, key, sep: sep2, value }) {
      let res = "";
      for (const st of start)
        res += st.source;
      if (key)
        res += stringifyToken(key);
      if (sep2)
        for (const st of sep2)
          res += st.source;
      if (value)
        res += stringifyToken(value);
      return res;
    }
    exports.stringify = stringify;
  }
});

// ../node_modules/yaml/dist/parse/cst-visit.js
var require_cst_visit = __commonJS({
  "../node_modules/yaml/dist/parse/cst-visit.js"(exports) {
    "use strict";
    var BREAK = /* @__PURE__ */ Symbol("break visit");
    var SKIP = /* @__PURE__ */ Symbol("skip children");
    var REMOVE = /* @__PURE__ */ Symbol("remove item");
    function visit(cst, visitor) {
      if ("type" in cst && cst.type === "document")
        cst = { start: cst.start, value: cst.value };
      _visit(Object.freeze([]), cst, visitor);
    }
    visit.BREAK = BREAK;
    visit.SKIP = SKIP;
    visit.REMOVE = REMOVE;
    visit.itemAtPath = (cst, path2) => {
      let item = cst;
      for (const [field, index] of path2) {
        const tok = item?.[field];
        if (tok && "items" in tok) {
          item = tok.items[index];
        } else
          return void 0;
      }
      return item;
    };
    visit.parentCollection = (cst, path2) => {
      const parent = visit.itemAtPath(cst, path2.slice(0, -1));
      const field = path2[path2.length - 1][0];
      const coll = parent?.[field];
      if (coll && "items" in coll)
        return coll;
      throw new Error("Parent collection not found");
    };
    function _visit(path2, item, visitor) {
      let ctrl = visitor(item, path2);
      if (typeof ctrl === "symbol")
        return ctrl;
      for (const field of ["key", "value"]) {
        const token = item[field];
        if (token && "items" in token) {
          for (let i = 0; i < token.items.length; ++i) {
            const ci = _visit(Object.freeze(path2.concat([[field, i]])), token.items[i], visitor);
            if (typeof ci === "number")
              i = ci - 1;
            else if (ci === BREAK)
              return BREAK;
            else if (ci === REMOVE) {
              token.items.splice(i, 1);
              i -= 1;
            }
          }
          if (typeof ctrl === "function" && field === "key")
            ctrl = ctrl(item, path2);
        }
      }
      return typeof ctrl === "function" ? ctrl(item, path2) : ctrl;
    }
    exports.visit = visit;
  }
});

// ../node_modules/yaml/dist/parse/cst.js
var require_cst = __commonJS({
  "../node_modules/yaml/dist/parse/cst.js"(exports) {
    "use strict";
    var cstScalar = require_cst_scalar();
    var cstStringify = require_cst_stringify();
    var cstVisit = require_cst_visit();
    var BOM = "\uFEFF";
    var DOCUMENT = "";
    var FLOW_END = "";
    var SCALAR = "";
    var isCollection = (token) => !!token && "items" in token;
    var isScalar = (token) => !!token && (token.type === "scalar" || token.type === "single-quoted-scalar" || token.type === "double-quoted-scalar" || token.type === "block-scalar");
    function prettyToken(token) {
      switch (token) {
        case BOM:
          return "<BOM>";
        case DOCUMENT:
          return "<DOC>";
        case FLOW_END:
          return "<FLOW_END>";
        case SCALAR:
          return "<SCALAR>";
        default:
          return JSON.stringify(token);
      }
    }
    function tokenType(source) {
      switch (source) {
        case BOM:
          return "byte-order-mark";
        case DOCUMENT:
          return "doc-mode";
        case FLOW_END:
          return "flow-error-end";
        case SCALAR:
          return "scalar";
        case "---":
          return "doc-start";
        case "...":
          return "doc-end";
        case "":
        case "\n":
        case "\r\n":
          return "newline";
        case "-":
          return "seq-item-ind";
        case "?":
          return "explicit-key-ind";
        case ":":
          return "map-value-ind";
        case "{":
          return "flow-map-start";
        case "}":
          return "flow-map-end";
        case "[":
          return "flow-seq-start";
        case "]":
          return "flow-seq-end";
        case ",":
          return "comma";
      }
      switch (source[0]) {
        case " ":
        case "	":
          return "space";
        case "#":
          return "comment";
        case "%":
          return "directive-line";
        case "*":
          return "alias";
        case "&":
          return "anchor";
        case "!":
          return "tag";
        case "'":
          return "single-quoted-scalar";
        case '"':
          return "double-quoted-scalar";
        case "|":
        case ">":
          return "block-scalar-header";
      }
      return null;
    }
    exports.createScalarToken = cstScalar.createScalarToken;
    exports.resolveAsScalar = cstScalar.resolveAsScalar;
    exports.setScalarValue = cstScalar.setScalarValue;
    exports.stringify = cstStringify.stringify;
    exports.visit = cstVisit.visit;
    exports.BOM = BOM;
    exports.DOCUMENT = DOCUMENT;
    exports.FLOW_END = FLOW_END;
    exports.SCALAR = SCALAR;
    exports.isCollection = isCollection;
    exports.isScalar = isScalar;
    exports.prettyToken = prettyToken;
    exports.tokenType = tokenType;
  }
});

// ../node_modules/yaml/dist/parse/lexer.js
var require_lexer = __commonJS({
  "../node_modules/yaml/dist/parse/lexer.js"(exports) {
    "use strict";
    var cst = require_cst();
    function isEmpty(ch) {
      switch (ch) {
        case void 0:
        case " ":
        case "\n":
        case "\r":
        case "	":
          return true;
        default:
          return false;
      }
    }
    var hexDigits = new Set("0123456789ABCDEFabcdef");
    var tagChars = new Set("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-#;/?:@&=+$_.!~*'()");
    var flowIndicatorChars = new Set(",[]{}");
    var invalidAnchorChars = new Set(" ,[]{}\n\r	");
    var isNotAnchorChar = (ch) => !ch || invalidAnchorChars.has(ch);
    var Lexer = class {
      constructor() {
        this.atEnd = false;
        this.blockScalarIndent = -1;
        this.blockScalarKeep = false;
        this.buffer = "";
        this.flowKey = false;
        this.flowLevel = 0;
        this.indentNext = 0;
        this.indentValue = 0;
        this.lineEndPos = null;
        this.next = null;
        this.pos = 0;
      }
      /**
       * Generate YAML tokens from the `source` string. If `incomplete`,
       * a part of the last line may be left as a buffer for the next call.
       *
       * @returns A generator of lexical tokens
       */
      *lex(source, incomplete = false) {
        if (source) {
          if (typeof source !== "string")
            throw TypeError("source is not a string");
          this.buffer = this.buffer ? this.buffer + source : source;
          this.lineEndPos = null;
        }
        this.atEnd = !incomplete;
        let next = this.next ?? "stream";
        while (next && (incomplete || this.hasChars(1)))
          next = yield* this.parseNext(next);
      }
      atLineEnd() {
        let i = this.pos;
        let ch = this.buffer[i];
        while (ch === " " || ch === "	")
          ch = this.buffer[++i];
        if (!ch || ch === "#" || ch === "\n")
          return true;
        if (ch === "\r")
          return this.buffer[i + 1] === "\n";
        return false;
      }
      charAt(n) {
        return this.buffer[this.pos + n];
      }
      continueScalar(offset) {
        let ch = this.buffer[offset];
        if (this.indentNext > 0) {
          let indent = 0;
          while (ch === " ")
            ch = this.buffer[++indent + offset];
          if (ch === "\r") {
            const next = this.buffer[indent + offset + 1];
            if (next === "\n" || !next && !this.atEnd)
              return offset + indent + 1;
          }
          return ch === "\n" || indent >= this.indentNext || !ch && !this.atEnd ? offset + indent : -1;
        }
        if (ch === "-" || ch === ".") {
          const dt = this.buffer.substr(offset, 3);
          if ((dt === "---" || dt === "...") && isEmpty(this.buffer[offset + 3]))
            return -1;
        }
        return offset;
      }
      getLine() {
        let end = this.lineEndPos;
        if (typeof end !== "number" || end !== -1 && end < this.pos) {
          end = this.buffer.indexOf("\n", this.pos);
          this.lineEndPos = end;
        }
        if (end === -1)
          return this.atEnd ? this.buffer.substring(this.pos) : null;
        if (this.buffer[end - 1] === "\r")
          end -= 1;
        return this.buffer.substring(this.pos, end);
      }
      hasChars(n) {
        return this.pos + n <= this.buffer.length;
      }
      setNext(state) {
        this.buffer = this.buffer.substring(this.pos);
        this.pos = 0;
        this.lineEndPos = null;
        this.next = state;
        return null;
      }
      peek(n) {
        return this.buffer.substr(this.pos, n);
      }
      *parseNext(next) {
        switch (next) {
          case "stream":
            return yield* this.parseStream();
          case "line-start":
            return yield* this.parseLineStart();
          case "block-start":
            return yield* this.parseBlockStart();
          case "doc":
            return yield* this.parseDocument();
          case "flow":
            return yield* this.parseFlowCollection();
          case "quoted-scalar":
            return yield* this.parseQuotedScalar();
          case "block-scalar":
            return yield* this.parseBlockScalar();
          case "plain-scalar":
            return yield* this.parsePlainScalar();
        }
      }
      *parseStream() {
        let line = this.getLine();
        if (line === null)
          return this.setNext("stream");
        if (line[0] === cst.BOM) {
          yield* this.pushCount(1);
          line = line.substring(1);
        }
        if (line[0] === "%") {
          let dirEnd = line.length;
          let cs = line.indexOf("#");
          while (cs !== -1) {
            const ch = line[cs - 1];
            if (ch === " " || ch === "	") {
              dirEnd = cs - 1;
              break;
            } else {
              cs = line.indexOf("#", cs + 1);
            }
          }
          while (true) {
            const ch = line[dirEnd - 1];
            if (ch === " " || ch === "	")
              dirEnd -= 1;
            else
              break;
          }
          const n = (yield* this.pushCount(dirEnd)) + (yield* this.pushSpaces(true));
          yield* this.pushCount(line.length - n);
          this.pushNewline();
          return "stream";
        }
        if (this.atLineEnd()) {
          const sp = yield* this.pushSpaces(true);
          yield* this.pushCount(line.length - sp);
          yield* this.pushNewline();
          return "stream";
        }
        yield cst.DOCUMENT;
        return yield* this.parseLineStart();
      }
      *parseLineStart() {
        const ch = this.charAt(0);
        if (!ch && !this.atEnd)
          return this.setNext("line-start");
        if (ch === "-" || ch === ".") {
          if (!this.atEnd && !this.hasChars(4))
            return this.setNext("line-start");
          const s = this.peek(3);
          if ((s === "---" || s === "...") && isEmpty(this.charAt(3))) {
            yield* this.pushCount(3);
            this.indentValue = 0;
            this.indentNext = 0;
            return s === "---" ? "doc" : "stream";
          }
        }
        this.indentValue = yield* this.pushSpaces(false);
        if (this.indentNext > this.indentValue && !isEmpty(this.charAt(1)))
          this.indentNext = this.indentValue;
        return yield* this.parseBlockStart();
      }
      *parseBlockStart() {
        const [ch0, ch1] = this.peek(2);
        if (!ch1 && !this.atEnd)
          return this.setNext("block-start");
        if ((ch0 === "-" || ch0 === "?" || ch0 === ":") && isEmpty(ch1)) {
          const n = (yield* this.pushCount(1)) + (yield* this.pushSpaces(true));
          this.indentNext = this.indentValue + 1;
          this.indentValue += n;
          return "block-start";
        }
        return "doc";
      }
      *parseDocument() {
        yield* this.pushSpaces(true);
        const line = this.getLine();
        if (line === null)
          return this.setNext("doc");
        let n = yield* this.pushIndicators();
        switch (line[n]) {
          case "#":
            yield* this.pushCount(line.length - n);
          // fallthrough
          case void 0:
            yield* this.pushNewline();
            return yield* this.parseLineStart();
          case "{":
          case "[":
            yield* this.pushCount(1);
            this.flowKey = false;
            this.flowLevel = 1;
            return "flow";
          case "}":
          case "]":
            yield* this.pushCount(1);
            return "doc";
          case "*":
            yield* this.pushUntil(isNotAnchorChar);
            return "doc";
          case '"':
          case "'":
            return yield* this.parseQuotedScalar();
          case "|":
          case ">":
            n += yield* this.parseBlockScalarHeader();
            n += yield* this.pushSpaces(true);
            yield* this.pushCount(line.length - n);
            yield* this.pushNewline();
            return yield* this.parseBlockScalar();
          default:
            return yield* this.parsePlainScalar();
        }
      }
      *parseFlowCollection() {
        let nl, sp;
        let indent = -1;
        do {
          nl = yield* this.pushNewline();
          if (nl > 0) {
            sp = yield* this.pushSpaces(false);
            this.indentValue = indent = sp;
          } else {
            sp = 0;
          }
          sp += yield* this.pushSpaces(true);
        } while (nl + sp > 0);
        const line = this.getLine();
        if (line === null)
          return this.setNext("flow");
        if (indent !== -1 && indent < this.indentNext && line[0] !== "#" || indent === 0 && (line.startsWith("---") || line.startsWith("...")) && isEmpty(line[3])) {
          const atFlowEndMarker = indent === this.indentNext - 1 && this.flowLevel === 1 && (line[0] === "]" || line[0] === "}");
          if (!atFlowEndMarker) {
            this.flowLevel = 0;
            yield cst.FLOW_END;
            return yield* this.parseLineStart();
          }
        }
        let n = 0;
        while (line[n] === ",") {
          n += yield* this.pushCount(1);
          n += yield* this.pushSpaces(true);
          this.flowKey = false;
        }
        n += yield* this.pushIndicators();
        switch (line[n]) {
          case void 0:
            return "flow";
          case "#":
            yield* this.pushCount(line.length - n);
            return "flow";
          case "{":
          case "[":
            yield* this.pushCount(1);
            this.flowKey = false;
            this.flowLevel += 1;
            return "flow";
          case "}":
          case "]":
            yield* this.pushCount(1);
            this.flowKey = true;
            this.flowLevel -= 1;
            return this.flowLevel ? "flow" : "doc";
          case "*":
            yield* this.pushUntil(isNotAnchorChar);
            return "flow";
          case '"':
          case "'":
            this.flowKey = true;
            return yield* this.parseQuotedScalar();
          case ":": {
            const next = this.charAt(1);
            if (this.flowKey || isEmpty(next) || next === ",") {
              this.flowKey = false;
              yield* this.pushCount(1);
              yield* this.pushSpaces(true);
              return "flow";
            }
          }
          // fallthrough
          default:
            this.flowKey = false;
            return yield* this.parsePlainScalar();
        }
      }
      *parseQuotedScalar() {
        const quote = this.charAt(0);
        let end = this.buffer.indexOf(quote, this.pos + 1);
        if (quote === "'") {
          while (end !== -1 && this.buffer[end + 1] === "'")
            end = this.buffer.indexOf("'", end + 2);
        } else {
          while (end !== -1) {
            let n = 0;
            while (this.buffer[end - 1 - n] === "\\")
              n += 1;
            if (n % 2 === 0)
              break;
            end = this.buffer.indexOf('"', end + 1);
          }
        }
        const qb = this.buffer.substring(0, end);
        let nl = qb.indexOf("\n", this.pos);
        if (nl !== -1) {
          while (nl !== -1) {
            const cs = this.continueScalar(nl + 1);
            if (cs === -1)
              break;
            nl = qb.indexOf("\n", cs);
          }
          if (nl !== -1) {
            end = nl - (qb[nl - 1] === "\r" ? 2 : 1);
          }
        }
        if (end === -1) {
          if (!this.atEnd)
            return this.setNext("quoted-scalar");
          end = this.buffer.length;
        }
        yield* this.pushToIndex(end + 1, false);
        return this.flowLevel ? "flow" : "doc";
      }
      *parseBlockScalarHeader() {
        this.blockScalarIndent = -1;
        this.blockScalarKeep = false;
        let i = this.pos;
        while (true) {
          const ch = this.buffer[++i];
          if (ch === "+")
            this.blockScalarKeep = true;
          else if (ch > "0" && ch <= "9")
            this.blockScalarIndent = Number(ch) - 1;
          else if (ch !== "-")
            break;
        }
        return yield* this.pushUntil((ch) => isEmpty(ch) || ch === "#");
      }
      *parseBlockScalar() {
        let nl = this.pos - 1;
        let indent = 0;
        let ch;
        loop: for (let i2 = this.pos; ch = this.buffer[i2]; ++i2) {
          switch (ch) {
            case " ":
              indent += 1;
              break;
            case "\n":
              nl = i2;
              indent = 0;
              break;
            case "\r": {
              const next = this.buffer[i2 + 1];
              if (!next && !this.atEnd)
                return this.setNext("block-scalar");
              if (next === "\n")
                break;
            }
            // fallthrough
            default:
              break loop;
          }
        }
        if (!ch && !this.atEnd)
          return this.setNext("block-scalar");
        if (indent >= this.indentNext) {
          if (this.blockScalarIndent === -1)
            this.indentNext = indent;
          else {
            this.indentNext = this.blockScalarIndent + (this.indentNext === 0 ? 1 : this.indentNext);
          }
          do {
            const cs = this.continueScalar(nl + 1);
            if (cs === -1)
              break;
            nl = this.buffer.indexOf("\n", cs);
          } while (nl !== -1);
          if (nl === -1) {
            if (!this.atEnd)
              return this.setNext("block-scalar");
            nl = this.buffer.length;
          }
        }
        let i = nl + 1;
        ch = this.buffer[i];
        while (ch === " ")
          ch = this.buffer[++i];
        if (ch === "	") {
          while (ch === "	" || ch === " " || ch === "\r" || ch === "\n")
            ch = this.buffer[++i];
          nl = i - 1;
        } else if (!this.blockScalarKeep) {
          do {
            let i2 = nl - 1;
            let ch2 = this.buffer[i2];
            if (ch2 === "\r")
              ch2 = this.buffer[--i2];
            const lastChar = i2;
            while (ch2 === " ")
              ch2 = this.buffer[--i2];
            if (ch2 === "\n" && i2 >= this.pos && i2 + 1 + indent > lastChar)
              nl = i2;
            else
              break;
          } while (true);
        }
        yield cst.SCALAR;
        yield* this.pushToIndex(nl + 1, true);
        return yield* this.parseLineStart();
      }
      *parsePlainScalar() {
        const inFlow = this.flowLevel > 0;
        let end = this.pos - 1;
        let i = this.pos - 1;
        let ch;
        while (ch = this.buffer[++i]) {
          if (ch === ":") {
            const next = this.buffer[i + 1];
            if (isEmpty(next) || inFlow && flowIndicatorChars.has(next))
              break;
            end = i;
          } else if (isEmpty(ch)) {
            let next = this.buffer[i + 1];
            if (ch === "\r") {
              if (next === "\n") {
                i += 1;
                ch = "\n";
                next = this.buffer[i + 1];
              } else
                end = i;
            }
            if (next === "#" || inFlow && flowIndicatorChars.has(next))
              break;
            if (ch === "\n") {
              const cs = this.continueScalar(i + 1);
              if (cs === -1)
                break;
              i = Math.max(i, cs - 2);
            }
          } else {
            if (inFlow && flowIndicatorChars.has(ch))
              break;
            end = i;
          }
        }
        if (!ch && !this.atEnd)
          return this.setNext("plain-scalar");
        yield cst.SCALAR;
        yield* this.pushToIndex(end + 1, true);
        return inFlow ? "flow" : "doc";
      }
      *pushCount(n) {
        if (n > 0) {
          yield this.buffer.substr(this.pos, n);
          this.pos += n;
          return n;
        }
        return 0;
      }
      *pushToIndex(i, allowEmpty) {
        const s = this.buffer.slice(this.pos, i);
        if (s) {
          yield s;
          this.pos += s.length;
          return s.length;
        } else if (allowEmpty)
          yield "";
        return 0;
      }
      *pushIndicators() {
        let n = 0;
        loop: while (true) {
          switch (this.charAt(0)) {
            case "!":
              n += yield* this.pushTag();
              n += yield* this.pushSpaces(true);
              continue loop;
            case "&":
              n += yield* this.pushUntil(isNotAnchorChar);
              n += yield* this.pushSpaces(true);
              continue loop;
            case "-":
            // this is an error
            case "?":
            // this is an error outside flow collections
            case ":": {
              const inFlow = this.flowLevel > 0;
              const ch1 = this.charAt(1);
              if (isEmpty(ch1) || inFlow && flowIndicatorChars.has(ch1)) {
                if (!inFlow)
                  this.indentNext = this.indentValue + 1;
                else if (this.flowKey)
                  this.flowKey = false;
                n += yield* this.pushCount(1);
                n += yield* this.pushSpaces(true);
                continue loop;
              }
            }
          }
          break loop;
        }
        return n;
      }
      *pushTag() {
        if (this.charAt(1) === "<") {
          let i = this.pos + 2;
          let ch = this.buffer[i];
          while (!isEmpty(ch) && ch !== ">")
            ch = this.buffer[++i];
          return yield* this.pushToIndex(ch === ">" ? i + 1 : i, false);
        } else {
          let i = this.pos + 1;
          let ch = this.buffer[i];
          while (ch) {
            if (tagChars.has(ch))
              ch = this.buffer[++i];
            else if (ch === "%" && hexDigits.has(this.buffer[i + 1]) && hexDigits.has(this.buffer[i + 2])) {
              ch = this.buffer[i += 3];
            } else
              break;
          }
          return yield* this.pushToIndex(i, false);
        }
      }
      *pushNewline() {
        const ch = this.buffer[this.pos];
        if (ch === "\n")
          return yield* this.pushCount(1);
        else if (ch === "\r" && this.charAt(1) === "\n")
          return yield* this.pushCount(2);
        else
          return 0;
      }
      *pushSpaces(allowTabs) {
        let i = this.pos - 1;
        let ch;
        do {
          ch = this.buffer[++i];
        } while (ch === " " || allowTabs && ch === "	");
        const n = i - this.pos;
        if (n > 0) {
          yield this.buffer.substr(this.pos, n);
          this.pos = i;
        }
        return n;
      }
      *pushUntil(test) {
        let i = this.pos;
        let ch = this.buffer[i];
        while (!test(ch))
          ch = this.buffer[++i];
        return yield* this.pushToIndex(i, false);
      }
    };
    exports.Lexer = Lexer;
  }
});

// ../node_modules/yaml/dist/parse/line-counter.js
var require_line_counter = __commonJS({
  "../node_modules/yaml/dist/parse/line-counter.js"(exports) {
    "use strict";
    var LineCounter = class {
      constructor() {
        this.lineStarts = [];
        this.addNewLine = (offset) => this.lineStarts.push(offset);
        this.linePos = (offset) => {
          let low = 0;
          let high = this.lineStarts.length;
          while (low < high) {
            const mid = low + high >> 1;
            if (this.lineStarts[mid] < offset)
              low = mid + 1;
            else
              high = mid;
          }
          if (this.lineStarts[low] === offset)
            return { line: low + 1, col: 1 };
          if (low === 0)
            return { line: 0, col: offset };
          const start = this.lineStarts[low - 1];
          return { line: low, col: offset - start + 1 };
        };
      }
    };
    exports.LineCounter = LineCounter;
  }
});

// ../node_modules/yaml/dist/parse/parser.js
var require_parser = __commonJS({
  "../node_modules/yaml/dist/parse/parser.js"(exports) {
    "use strict";
    var node_process = __require("process");
    var cst = require_cst();
    var lexer = require_lexer();
    function includesToken(list, type) {
      for (let i = 0; i < list.length; ++i)
        if (list[i].type === type)
          return true;
      return false;
    }
    function findNonEmptyIndex(list) {
      for (let i = 0; i < list.length; ++i) {
        switch (list[i].type) {
          case "space":
          case "comment":
          case "newline":
            break;
          default:
            return i;
        }
      }
      return -1;
    }
    function isFlowToken(token) {
      switch (token?.type) {
        case "alias":
        case "scalar":
        case "single-quoted-scalar":
        case "double-quoted-scalar":
        case "flow-collection":
          return true;
        default:
          return false;
      }
    }
    function getPrevProps(parent) {
      switch (parent.type) {
        case "document":
          return parent.start;
        case "block-map": {
          const it = parent.items[parent.items.length - 1];
          return it.sep ?? it.start;
        }
        case "block-seq":
          return parent.items[parent.items.length - 1].start;
        /* istanbul ignore next should not happen */
        default:
          return [];
      }
    }
    function getFirstKeyStartProps(prev) {
      if (prev.length === 0)
        return [];
      let i = prev.length;
      loop: while (--i >= 0) {
        switch (prev[i].type) {
          case "doc-start":
          case "explicit-key-ind":
          case "map-value-ind":
          case "seq-item-ind":
          case "newline":
            break loop;
        }
      }
      while (prev[++i]?.type === "space") {
      }
      return prev.splice(i, prev.length);
    }
    function arrayPushArray(target, source) {
      if (source.length < 1e5)
        Array.prototype.push.apply(target, source);
      else
        for (let i = 0; i < source.length; ++i)
          target.push(source[i]);
    }
    function fixFlowSeqItems(fc) {
      if (fc.start.type === "flow-seq-start") {
        for (const it of fc.items) {
          if (it.sep && !it.value && !includesToken(it.start, "explicit-key-ind") && !includesToken(it.sep, "map-value-ind")) {
            if (it.key)
              it.value = it.key;
            delete it.key;
            if (isFlowToken(it.value)) {
              if (it.value.end)
                arrayPushArray(it.value.end, it.sep);
              else
                it.value.end = it.sep;
            } else
              arrayPushArray(it.start, it.sep);
            delete it.sep;
          }
        }
      }
    }
    var Parser = class {
      /**
       * @param onNewLine - If defined, called separately with the start position of
       *   each new line (in `parse()`, including the start of input).
       */
      constructor(onNewLine) {
        this.atNewLine = true;
        this.atScalar = false;
        this.indent = 0;
        this.offset = 0;
        this.onKeyLine = false;
        this.stack = [];
        this.source = "";
        this.type = "";
        this.lexer = new lexer.Lexer();
        this.onNewLine = onNewLine;
      }
      /**
       * Parse `source` as a YAML stream.
       * If `incomplete`, a part of the last line may be left as a buffer for the next call.
       *
       * Errors are not thrown, but yielded as `{ type: 'error', message }` tokens.
       *
       * @returns A generator of tokens representing each directive, document, and other structure.
       */
      *parse(source, incomplete = false) {
        if (this.onNewLine && this.offset === 0)
          this.onNewLine(0);
        for (const lexeme of this.lexer.lex(source, incomplete))
          yield* this.next(lexeme);
        if (!incomplete)
          yield* this.end();
      }
      /**
       * Advance the parser by the `source` of one lexical token.
       */
      *next(source) {
        this.source = source;
        if (node_process.env.LOG_TOKENS)
          console.log("|", cst.prettyToken(source));
        if (this.atScalar) {
          this.atScalar = false;
          yield* this.step();
          this.offset += source.length;
          return;
        }
        const type = cst.tokenType(source);
        if (!type) {
          const message = `Not a YAML token: ${source}`;
          yield* this.pop({ type: "error", offset: this.offset, message, source });
          this.offset += source.length;
        } else if (type === "scalar") {
          this.atNewLine = false;
          this.atScalar = true;
          this.type = "scalar";
        } else {
          this.type = type;
          yield* this.step();
          switch (type) {
            case "newline":
              this.atNewLine = true;
              this.indent = 0;
              if (this.onNewLine)
                this.onNewLine(this.offset + source.length);
              break;
            case "space":
              if (this.atNewLine && source[0] === " ")
                this.indent += source.length;
              break;
            case "explicit-key-ind":
            case "map-value-ind":
            case "seq-item-ind":
              if (this.atNewLine)
                this.indent += source.length;
              break;
            case "doc-mode":
            case "flow-error-end":
              return;
            default:
              this.atNewLine = false;
          }
          this.offset += source.length;
        }
      }
      /** Call at end of input to push out any remaining constructions */
      *end() {
        while (this.stack.length > 0)
          yield* this.pop();
      }
      get sourceToken() {
        const st = {
          type: this.type,
          offset: this.offset,
          indent: this.indent,
          source: this.source
        };
        return st;
      }
      *step() {
        const top = this.peek(1);
        if (this.type === "doc-end" && top?.type !== "doc-end") {
          while (this.stack.length > 0)
            yield* this.pop();
          this.stack.push({
            type: "doc-end",
            offset: this.offset,
            source: this.source
          });
          return;
        }
        if (!top)
          return yield* this.stream();
        switch (top.type) {
          case "document":
            return yield* this.document(top);
          case "alias":
          case "scalar":
          case "single-quoted-scalar":
          case "double-quoted-scalar":
            return yield* this.scalar(top);
          case "block-scalar":
            return yield* this.blockScalar(top);
          case "block-map":
            return yield* this.blockMap(top);
          case "block-seq":
            return yield* this.blockSequence(top);
          case "flow-collection":
            return yield* this.flowCollection(top);
          case "doc-end":
            return yield* this.documentEnd(top);
        }
        yield* this.pop();
      }
      peek(n) {
        return this.stack[this.stack.length - n];
      }
      *pop(error) {
        const token = error ?? this.stack.pop();
        if (!token) {
          const message = "Tried to pop an empty stack";
          yield { type: "error", offset: this.offset, source: "", message };
        } else if (this.stack.length === 0) {
          yield token;
        } else {
          const top = this.peek(1);
          if (token.type === "block-scalar") {
            token.indent = "indent" in top ? top.indent : 0;
          } else if (token.type === "flow-collection" && top.type === "document") {
            token.indent = 0;
          }
          if (token.type === "flow-collection")
            fixFlowSeqItems(token);
          switch (top.type) {
            case "document":
              top.value = token;
              break;
            case "block-scalar":
              top.props.push(token);
              break;
            case "block-map": {
              const it = top.items[top.items.length - 1];
              if (it.value) {
                top.items.push({ start: [], key: token, sep: [] });
                this.onKeyLine = true;
                return;
              } else if (it.sep) {
                it.value = token;
              } else {
                Object.assign(it, { key: token, sep: [] });
                this.onKeyLine = !it.explicitKey;
                return;
              }
              break;
            }
            case "block-seq": {
              const it = top.items[top.items.length - 1];
              if (it.value)
                top.items.push({ start: [], value: token });
              else
                it.value = token;
              break;
            }
            case "flow-collection": {
              const it = top.items[top.items.length - 1];
              if (!it || it.value)
                top.items.push({ start: [], key: token, sep: [] });
              else if (it.sep)
                it.value = token;
              else
                Object.assign(it, { key: token, sep: [] });
              return;
            }
            /* istanbul ignore next should not happen */
            default:
              yield* this.pop();
              yield* this.pop(token);
          }
          if ((top.type === "document" || top.type === "block-map" || top.type === "block-seq") && (token.type === "block-map" || token.type === "block-seq")) {
            const last = token.items[token.items.length - 1];
            if (last && !last.sep && !last.value && last.start.length > 0 && findNonEmptyIndex(last.start) === -1 && (token.indent === 0 || last.start.every((st) => st.type !== "comment" || st.indent < token.indent))) {
              if (top.type === "document")
                top.end = last.start;
              else
                top.items.push({ start: last.start });
              token.items.splice(-1, 1);
            }
          }
        }
      }
      *stream() {
        switch (this.type) {
          case "directive-line":
            yield { type: "directive", offset: this.offset, source: this.source };
            return;
          case "byte-order-mark":
          case "space":
          case "comment":
          case "newline":
            yield this.sourceToken;
            return;
          case "doc-mode":
          case "doc-start": {
            const doc = {
              type: "document",
              offset: this.offset,
              start: []
            };
            if (this.type === "doc-start")
              doc.start.push(this.sourceToken);
            this.stack.push(doc);
            return;
          }
        }
        yield {
          type: "error",
          offset: this.offset,
          message: `Unexpected ${this.type} token in YAML stream`,
          source: this.source
        };
      }
      *document(doc) {
        if (doc.value)
          return yield* this.lineEnd(doc);
        switch (this.type) {
          case "doc-start": {
            if (findNonEmptyIndex(doc.start) !== -1) {
              yield* this.pop();
              yield* this.step();
            } else
              doc.start.push(this.sourceToken);
            return;
          }
          case "anchor":
          case "tag":
          case "space":
          case "comment":
          case "newline":
            doc.start.push(this.sourceToken);
            return;
        }
        const bv = this.startBlockValue(doc);
        if (bv)
          this.stack.push(bv);
        else {
          yield {
            type: "error",
            offset: this.offset,
            message: `Unexpected ${this.type} token in YAML document`,
            source: this.source
          };
        }
      }
      *scalar(scalar) {
        if (this.type === "map-value-ind") {
          const prev = getPrevProps(this.peek(2));
          const start = getFirstKeyStartProps(prev);
          let sep2;
          if (scalar.end) {
            sep2 = scalar.end;
            sep2.push(this.sourceToken);
            delete scalar.end;
          } else
            sep2 = [this.sourceToken];
          const map = {
            type: "block-map",
            offset: scalar.offset,
            indent: scalar.indent,
            items: [{ start, key: scalar, sep: sep2 }]
          };
          this.onKeyLine = true;
          this.stack[this.stack.length - 1] = map;
        } else
          yield* this.lineEnd(scalar);
      }
      *blockScalar(scalar) {
        switch (this.type) {
          case "space":
          case "comment":
          case "newline":
            scalar.props.push(this.sourceToken);
            return;
          case "scalar":
            scalar.source = this.source;
            this.atNewLine = true;
            this.indent = 0;
            if (this.onNewLine) {
              let nl = this.source.indexOf("\n") + 1;
              while (nl !== 0) {
                this.onNewLine(this.offset + nl);
                nl = this.source.indexOf("\n", nl) + 1;
              }
            }
            yield* this.pop();
            break;
          /* istanbul ignore next should not happen */
          default:
            yield* this.pop();
            yield* this.step();
        }
      }
      *blockMap(map) {
        const it = map.items[map.items.length - 1];
        switch (this.type) {
          case "newline":
            this.onKeyLine = false;
            if (it.value) {
              const end = "end" in it.value ? it.value.end : void 0;
              const last = Array.isArray(end) ? end[end.length - 1] : void 0;
              if (last?.type === "comment")
                end?.push(this.sourceToken);
              else
                map.items.push({ start: [this.sourceToken] });
            } else if (it.sep) {
              it.sep.push(this.sourceToken);
            } else {
              it.start.push(this.sourceToken);
            }
            return;
          case "space":
          case "comment":
            if (it.value) {
              map.items.push({ start: [this.sourceToken] });
            } else if (it.sep) {
              it.sep.push(this.sourceToken);
            } else {
              if (this.atIndentedComment(it.start, map.indent)) {
                const prev = map.items[map.items.length - 2];
                const end = prev?.value?.end;
                if (Array.isArray(end)) {
                  arrayPushArray(end, it.start);
                  end.push(this.sourceToken);
                  map.items.pop();
                  return;
                }
              }
              it.start.push(this.sourceToken);
            }
            return;
        }
        if (this.indent >= map.indent) {
          const atMapIndent = !this.onKeyLine && this.indent === map.indent;
          const atNextItem = atMapIndent && (it.sep || it.explicitKey) && this.type !== "seq-item-ind";
          let start = [];
          if (atNextItem && it.sep && !it.value) {
            const nl = [];
            for (let i = 0; i < it.sep.length; ++i) {
              const st = it.sep[i];
              switch (st.type) {
                case "newline":
                  nl.push(i);
                  break;
                case "space":
                  break;
                case "comment":
                  if (st.indent > map.indent)
                    nl.length = 0;
                  break;
                default:
                  nl.length = 0;
              }
            }
            if (nl.length >= 2)
              start = it.sep.splice(nl[1]);
          }
          switch (this.type) {
            case "anchor":
            case "tag":
              if (atNextItem || it.value) {
                start.push(this.sourceToken);
                map.items.push({ start });
                this.onKeyLine = true;
              } else if (it.sep) {
                it.sep.push(this.sourceToken);
              } else {
                it.start.push(this.sourceToken);
              }
              return;
            case "explicit-key-ind":
              if (!it.sep && !it.explicitKey) {
                it.start.push(this.sourceToken);
                it.explicitKey = true;
              } else if (atNextItem || it.value) {
                start.push(this.sourceToken);
                map.items.push({ start, explicitKey: true });
              } else {
                this.stack.push({
                  type: "block-map",
                  offset: this.offset,
                  indent: this.indent,
                  items: [{ start: [this.sourceToken], explicitKey: true }]
                });
              }
              this.onKeyLine = true;
              return;
            case "map-value-ind":
              if (it.explicitKey) {
                if (!it.sep) {
                  if (includesToken(it.start, "newline")) {
                    Object.assign(it, { key: null, sep: [this.sourceToken] });
                  } else {
                    const start2 = getFirstKeyStartProps(it.start);
                    this.stack.push({
                      type: "block-map",
                      offset: this.offset,
                      indent: this.indent,
                      items: [{ start: start2, key: null, sep: [this.sourceToken] }]
                    });
                  }
                } else if (it.value) {
                  map.items.push({ start: [], key: null, sep: [this.sourceToken] });
                } else if (includesToken(it.sep, "map-value-ind")) {
                  this.stack.push({
                    type: "block-map",
                    offset: this.offset,
                    indent: this.indent,
                    items: [{ start, key: null, sep: [this.sourceToken] }]
                  });
                } else if (isFlowToken(it.key) && !includesToken(it.sep, "newline")) {
                  const start2 = getFirstKeyStartProps(it.start);
                  const key = it.key;
                  const sep2 = it.sep;
                  sep2.push(this.sourceToken);
                  delete it.key;
                  delete it.sep;
                  this.stack.push({
                    type: "block-map",
                    offset: this.offset,
                    indent: this.indent,
                    items: [{ start: start2, key, sep: sep2 }]
                  });
                } else if (start.length > 0) {
                  it.sep = it.sep.concat(start, this.sourceToken);
                } else {
                  it.sep.push(this.sourceToken);
                }
              } else {
                if (!it.sep) {
                  Object.assign(it, { key: null, sep: [this.sourceToken] });
                } else if (it.value || atNextItem) {
                  map.items.push({ start, key: null, sep: [this.sourceToken] });
                } else if (includesToken(it.sep, "map-value-ind")) {
                  this.stack.push({
                    type: "block-map",
                    offset: this.offset,
                    indent: this.indent,
                    items: [{ start: [], key: null, sep: [this.sourceToken] }]
                  });
                } else {
                  it.sep.push(this.sourceToken);
                }
              }
              this.onKeyLine = true;
              return;
            case "alias":
            case "scalar":
            case "single-quoted-scalar":
            case "double-quoted-scalar": {
              const fs = this.flowScalar(this.type);
              if (atNextItem || it.value) {
                map.items.push({ start, key: fs, sep: [] });
                this.onKeyLine = true;
              } else if (it.sep) {
                this.stack.push(fs);
              } else {
                Object.assign(it, { key: fs, sep: [] });
                this.onKeyLine = true;
              }
              return;
            }
            default: {
              const bv = this.startBlockValue(map);
              if (bv) {
                if (bv.type === "block-seq") {
                  if (!it.explicitKey && it.sep && !includesToken(it.sep, "newline")) {
                    yield* this.pop({
                      type: "error",
                      offset: this.offset,
                      message: "Unexpected block-seq-ind on same line with key",
                      source: this.source
                    });
                    return;
                  }
                } else if (atMapIndent) {
                  map.items.push({ start });
                }
                this.stack.push(bv);
                return;
              }
            }
          }
        }
        yield* this.pop();
        yield* this.step();
      }
      *blockSequence(seq) {
        const it = seq.items[seq.items.length - 1];
        switch (this.type) {
          case "newline":
            if (it.value) {
              const end = "end" in it.value ? it.value.end : void 0;
              const last = Array.isArray(end) ? end[end.length - 1] : void 0;
              if (last?.type === "comment")
                end?.push(this.sourceToken);
              else
                seq.items.push({ start: [this.sourceToken] });
            } else
              it.start.push(this.sourceToken);
            return;
          case "space":
          case "comment":
            if (it.value)
              seq.items.push({ start: [this.sourceToken] });
            else {
              if (this.atIndentedComment(it.start, seq.indent)) {
                const prev = seq.items[seq.items.length - 2];
                const end = prev?.value?.end;
                if (Array.isArray(end)) {
                  arrayPushArray(end, it.start);
                  end.push(this.sourceToken);
                  seq.items.pop();
                  return;
                }
              }
              it.start.push(this.sourceToken);
            }
            return;
          case "anchor":
          case "tag":
            if (it.value || this.indent <= seq.indent)
              break;
            it.start.push(this.sourceToken);
            return;
          case "seq-item-ind":
            if (this.indent !== seq.indent)
              break;
            if (it.value || includesToken(it.start, "seq-item-ind"))
              seq.items.push({ start: [this.sourceToken] });
            else
              it.start.push(this.sourceToken);
            return;
        }
        if (this.indent > seq.indent) {
          const bv = this.startBlockValue(seq);
          if (bv) {
            this.stack.push(bv);
            return;
          }
        }
        yield* this.pop();
        yield* this.step();
      }
      *flowCollection(fc) {
        const it = fc.items[fc.items.length - 1];
        if (this.type === "flow-error-end") {
          let top;
          do {
            yield* this.pop();
            top = this.peek(1);
          } while (top?.type === "flow-collection");
        } else if (fc.end.length === 0) {
          switch (this.type) {
            case "comma":
            case "explicit-key-ind":
              if (!it || it.sep)
                fc.items.push({ start: [this.sourceToken] });
              else
                it.start.push(this.sourceToken);
              return;
            case "map-value-ind":
              if (!it || it.value)
                fc.items.push({ start: [], key: null, sep: [this.sourceToken] });
              else if (it.sep)
                it.sep.push(this.sourceToken);
              else
                Object.assign(it, { key: null, sep: [this.sourceToken] });
              return;
            case "space":
            case "comment":
            case "newline":
            case "anchor":
            case "tag":
              if (!it || it.value)
                fc.items.push({ start: [this.sourceToken] });
              else if (it.sep)
                it.sep.push(this.sourceToken);
              else
                it.start.push(this.sourceToken);
              return;
            case "alias":
            case "scalar":
            case "single-quoted-scalar":
            case "double-quoted-scalar": {
              const fs = this.flowScalar(this.type);
              if (!it || it.value)
                fc.items.push({ start: [], key: fs, sep: [] });
              else if (it.sep)
                this.stack.push(fs);
              else
                Object.assign(it, { key: fs, sep: [] });
              return;
            }
            case "flow-map-end":
            case "flow-seq-end":
              fc.end.push(this.sourceToken);
              return;
          }
          const bv = this.startBlockValue(fc);
          if (bv)
            this.stack.push(bv);
          else {
            yield* this.pop();
            yield* this.step();
          }
        } else {
          const parent = this.peek(2);
          if (parent.type === "block-map" && (this.type === "map-value-ind" && parent.indent === fc.indent || this.type === "newline" && !parent.items[parent.items.length - 1].sep)) {
            yield* this.pop();
            yield* this.step();
          } else if (this.type === "map-value-ind" && parent.type !== "flow-collection") {
            const prev = getPrevProps(parent);
            const start = getFirstKeyStartProps(prev);
            fixFlowSeqItems(fc);
            const sep2 = fc.end.splice(1, fc.end.length);
            sep2.push(this.sourceToken);
            const map = {
              type: "block-map",
              offset: fc.offset,
              indent: fc.indent,
              items: [{ start, key: fc, sep: sep2 }]
            };
            this.onKeyLine = true;
            this.stack[this.stack.length - 1] = map;
          } else {
            yield* this.lineEnd(fc);
          }
        }
      }
      flowScalar(type) {
        if (this.onNewLine) {
          let nl = this.source.indexOf("\n") + 1;
          while (nl !== 0) {
            this.onNewLine(this.offset + nl);
            nl = this.source.indexOf("\n", nl) + 1;
          }
        }
        return {
          type,
          offset: this.offset,
          indent: this.indent,
          source: this.source
        };
      }
      startBlockValue(parent) {
        switch (this.type) {
          case "alias":
          case "scalar":
          case "single-quoted-scalar":
          case "double-quoted-scalar":
            return this.flowScalar(this.type);
          case "block-scalar-header":
            return {
              type: "block-scalar",
              offset: this.offset,
              indent: this.indent,
              props: [this.sourceToken],
              source: ""
            };
          case "flow-map-start":
          case "flow-seq-start":
            return {
              type: "flow-collection",
              offset: this.offset,
              indent: this.indent,
              start: this.sourceToken,
              items: [],
              end: []
            };
          case "seq-item-ind":
            return {
              type: "block-seq",
              offset: this.offset,
              indent: this.indent,
              items: [{ start: [this.sourceToken] }]
            };
          case "explicit-key-ind": {
            this.onKeyLine = true;
            const prev = getPrevProps(parent);
            const start = getFirstKeyStartProps(prev);
            start.push(this.sourceToken);
            return {
              type: "block-map",
              offset: this.offset,
              indent: this.indent,
              items: [{ start, explicitKey: true }]
            };
          }
          case "map-value-ind": {
            this.onKeyLine = true;
            const prev = getPrevProps(parent);
            const start = getFirstKeyStartProps(prev);
            return {
              type: "block-map",
              offset: this.offset,
              indent: this.indent,
              items: [{ start, key: null, sep: [this.sourceToken] }]
            };
          }
        }
        return null;
      }
      atIndentedComment(start, indent) {
        if (this.type !== "comment")
          return false;
        if (this.indent <= indent)
          return false;
        return start.every((st) => st.type === "newline" || st.type === "space");
      }
      *documentEnd(docEnd) {
        if (this.type !== "doc-mode") {
          if (docEnd.end)
            docEnd.end.push(this.sourceToken);
          else
            docEnd.end = [this.sourceToken];
          if (this.type === "newline")
            yield* this.pop();
        }
      }
      *lineEnd(token) {
        switch (this.type) {
          case "comma":
          case "doc-start":
          case "doc-end":
          case "flow-seq-end":
          case "flow-map-end":
          case "map-value-ind":
            yield* this.pop();
            yield* this.step();
            break;
          case "newline":
            this.onKeyLine = false;
          // fallthrough
          case "space":
          case "comment":
          default:
            if (token.end)
              token.end.push(this.sourceToken);
            else
              token.end = [this.sourceToken];
            if (this.type === "newline")
              yield* this.pop();
        }
      }
    };
    exports.Parser = Parser;
  }
});

// ../node_modules/yaml/dist/public-api.js
var require_public_api = __commonJS({
  "../node_modules/yaml/dist/public-api.js"(exports) {
    "use strict";
    var composer = require_composer();
    var Document = require_Document();
    var errors = require_errors2();
    var log = require_log();
    var identity = require_identity();
    var lineCounter = require_line_counter();
    var parser = require_parser();
    function parseOptions(options) {
      const prettyErrors = options.prettyErrors !== false;
      const lineCounter$1 = options.lineCounter || prettyErrors && new lineCounter.LineCounter() || null;
      return { lineCounter: lineCounter$1, prettyErrors };
    }
    function parseAllDocuments(source, options = {}) {
      const { lineCounter: lineCounter2, prettyErrors } = parseOptions(options);
      const parser$1 = new parser.Parser(lineCounter2?.addNewLine);
      const composer$1 = new composer.Composer(options);
      const docs = Array.from(composer$1.compose(parser$1.parse(source)));
      if (prettyErrors && lineCounter2)
        for (const doc of docs) {
          doc.errors.forEach(errors.prettifyError(source, lineCounter2));
          doc.warnings.forEach(errors.prettifyError(source, lineCounter2));
        }
      if (docs.length > 0)
        return docs;
      return Object.assign([], { empty: true }, composer$1.streamInfo());
    }
    function parseDocument(source, options = {}) {
      const { lineCounter: lineCounter2, prettyErrors } = parseOptions(options);
      const parser$1 = new parser.Parser(lineCounter2?.addNewLine);
      const composer$1 = new composer.Composer(options);
      let doc = null;
      for (const _doc of composer$1.compose(parser$1.parse(source), true, source.length)) {
        if (!doc)
          doc = _doc;
        else if (doc.options.logLevel !== "silent") {
          doc.errors.push(new errors.YAMLParseError(_doc.range.slice(0, 2), "MULTIPLE_DOCS", "Source contains multiple documents; please use YAML.parseAllDocuments()"));
          break;
        }
      }
      if (prettyErrors && lineCounter2) {
        doc.errors.forEach(errors.prettifyError(source, lineCounter2));
        doc.warnings.forEach(errors.prettifyError(source, lineCounter2));
      }
      return doc;
    }
    function parse(src, reviver, options) {
      let _reviver = void 0;
      if (typeof reviver === "function") {
        _reviver = reviver;
      } else if (options === void 0 && reviver && typeof reviver === "object") {
        options = reviver;
      }
      const doc = parseDocument(src, options);
      if (!doc)
        return null;
      doc.warnings.forEach((warning) => log.warn(doc.options.logLevel, warning));
      if (doc.errors.length > 0) {
        if (doc.options.logLevel !== "silent")
          throw doc.errors[0];
        else
          doc.errors = [];
      }
      return doc.toJS(Object.assign({ reviver: _reviver }, options));
    }
    function stringify(value, replacer, options) {
      let _replacer = null;
      if (typeof replacer === "function" || Array.isArray(replacer)) {
        _replacer = replacer;
      } else if (options === void 0 && replacer) {
        options = replacer;
      }
      if (typeof options === "string")
        options = options.length;
      if (typeof options === "number") {
        const indent = Math.round(options);
        options = indent < 1 ? void 0 : indent > 8 ? { indent: 8 } : { indent };
      }
      if (value === void 0) {
        const { keepUndefined } = options ?? replacer ?? {};
        if (!keepUndefined)
          return void 0;
      }
      if (identity.isDocument(value) && !_replacer)
        return value.toString(options);
      return new Document.Document(value, _replacer, options).toString(options);
    }
    exports.parse = parse;
    exports.parseAllDocuments = parseAllDocuments;
    exports.parseDocument = parseDocument;
    exports.stringify = stringify;
  }
});

// ../node_modules/yaml/dist/index.js
var require_dist2 = __commonJS({
  "../node_modules/yaml/dist/index.js"(exports) {
    "use strict";
    var composer = require_composer();
    var Document = require_Document();
    var Schema = require_Schema();
    var errors = require_errors2();
    var Alias = require_Alias();
    var identity = require_identity();
    var Pair = require_Pair();
    var Scalar = require_Scalar();
    var YAMLMap = require_YAMLMap();
    var YAMLSeq = require_YAMLSeq();
    var cst = require_cst();
    var lexer = require_lexer();
    var lineCounter = require_line_counter();
    var parser = require_parser();
    var publicApi = require_public_api();
    var visit = require_visit();
    exports.Composer = composer.Composer;
    exports.Document = Document.Document;
    exports.Schema = Schema.Schema;
    exports.YAMLError = errors.YAMLError;
    exports.YAMLParseError = errors.YAMLParseError;
    exports.YAMLWarning = errors.YAMLWarning;
    exports.Alias = Alias.Alias;
    exports.isAlias = identity.isAlias;
    exports.isCollection = identity.isCollection;
    exports.isDocument = identity.isDocument;
    exports.isMap = identity.isMap;
    exports.isNode = identity.isNode;
    exports.isPair = identity.isPair;
    exports.isScalar = identity.isScalar;
    exports.isSeq = identity.isSeq;
    exports.Pair = Pair.Pair;
    exports.Scalar = Scalar.Scalar;
    exports.YAMLMap = YAMLMap.YAMLMap;
    exports.YAMLSeq = YAMLSeq.YAMLSeq;
    exports.CST = cst;
    exports.Lexer = lexer.Lexer;
    exports.LineCounter = lineCounter.LineCounter;
    exports.Parser = parser.Parser;
    exports.parse = publicApi.parse;
    exports.parseAllDocuments = publicApi.parseAllDocuments;
    exports.parseDocument = publicApi.parseDocument;
    exports.stringify = publicApi.stringify;
    exports.visit = visit.visit;
    exports.visitAsync = visit.visitAsync;
  }
});

// src/cli.ts
import { existsSync as existsSync17, readFileSync as readFileSync16 } from "node:fs";
import { dirname as dirname5, join as join24 } from "node:path";
import { fileURLToPath as fileURLToPath2 } from "node:url";
import { execFileSync as execFileSync8 } from "node:child_process";

// src/lib/github.ts
import { spawn } from "node:child_process";

// src/lib/gitdata.ts
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
var MAX_BUFFER = 64 * 1024 * 1024;
var GitData = class {
  constructor(remote) {
    this.remote = remote;
  }
  remote;
  dir = null;
  fetching = Promise.resolve();
  /** The commit the ref points at on the remote now, fetched; null when there is no such ref. */
  async head(ref) {
    return this.inTurn(async () => {
      try {
        await this.git(["fetch", "--quiet", "--no-tags", "--depth=1", this.remote.url, `+${ref}:${ref}`]);
      } catch (e) {
        if (/couldn't find remote ref/i.test(e.message)) return null;
        throw e;
      }
      return (await this.git(["rev-parse", ref])).trim();
    });
  }
  /** A commit's tree, every entry under it. */
  async tree(commit) {
    await this.have(commit);
    const sha = (await this.git(["rev-parse", `${commit}^{tree}`])).trim();
    const listing = await this.git(["ls-tree", "-r", "-z", "--full-tree", commit]);
    const tree = listing.split("\0").flatMap((line) => {
      const m = /^(\d+) (blob|tree|commit) ([0-9a-f]+)\t([\s\S]+)$/.exec(line);
      return m === null ? [] : [{ mode: m[1], type: m[2], sha: m[3], path: m[4] }];
    });
    return { sha, tree };
  }
  /** A blob's text. Throws when it has not been fetched. */
  async blob(sha) {
    return this.git(["cat-file", "blob", sha]);
  }
  /** Fetch a commit this copy does not hold, such as one just written through the API. */
  async have(commit) {
    await this.inTurn(async () => {
      try {
        await this.git(["cat-file", "-e", `${commit}^{tree}`]);
      } catch {
        await this.git(["fetch", "--quiet", "--no-tags", "--depth=1", this.remote.url, commit]);
      }
    });
  }
  /** One fetch at a time: two into one repository collide on its locks. */
  inTurn(work) {
    const next = this.fetching.then(work, work);
    this.fetching = next.catch(() => void 0);
    return next;
  }
  repository() {
    this.dir ??= (async () => {
      const dir = mkdtempSync(join(tmpdir(), "bsf-data-"));
      process.once("exit", () => {
        try {
          rmSync(dir, { recursive: true, force: true });
        } catch {
        }
      });
      await run(["init", "--bare", "--quiet", dir], process.env);
      return dir;
    })();
    return this.dir;
  }
  async git(args) {
    const dir = await this.repository();
    const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
    const token = await this.remote.token();
    if (token !== void 0 && token !== "" && /^https?:/.test(this.remote.url)) {
      env["GIT_CONFIG_COUNT"] = "1";
      env["GIT_CONFIG_KEY_0"] = "http.extraheader";
      env["GIT_CONFIG_VALUE_0"] = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`;
    }
    return run(["--git-dir", dir, ...args], env);
  }
};
function run(args, env) {
  return new Promise((resolve4, reject) => {
    execFile("git", [...args], { env, maxBuffer: MAX_BUFFER, timeout: 12e4, encoding: "utf8" }, (err, stdout2, stderr) => {
      if (err === null) resolve4(stdout2);
      else reject(new Error(`git ${args.find((a) => ["init", "fetch", "rev-parse", "ls-tree", "cat-file"].includes(a)) ?? ""} failed: ${stderr.trim() || err.message}`));
    });
  });
}

// src/lib/github.ts
var apiCalls = 0;
function execWithInput(file, args, opts) {
  if (file === "gh") apiCalls++;
  return new Promise((resolve4, reject) => {
    const child = spawn(file, [...args], { env: opts.env, stdio: ["pipe", "pipe", "pipe"] });
    let killed = false;
    const timer = setTimeout(
      () => {
        killed = true;
        child.kill("SIGKILL");
        reject(new Error(`${file} did not finish in time and was killed`));
      },
      opts.timeoutMs ?? 15 * 60 * 1e3
    );
    let stdout2 = "";
    let stderr = "";
    let overflow = false;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => {
      if (stdout2.length + d.length > opts.maxBuffer) overflow = true;
      else stdout2 += d;
    });
    child.stderr.on("data", (d) => {
      stderr += d.slice(0, 8192);
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (killed) return;
      if (overflow) reject(new Error(`output exceeded ${opts.maxBuffer} bytes`));
      else if (code === 0) resolve4({ stdout: stdout2 });
      else reject(Object.assign(new Error(stderr.trim() || `${file} exited ${String(code)}`), { stderr, stdout: stdout2 }));
    });
    child.stdin.on("error", () => void 0);
    child.stdin.end(opts.input);
  });
}
function rateLimited(text) {
  if (/secondary rate limit|abuse detection/i.test(text)) return "secondary";
  if (/API rate limit exceeded/i.test(text)) return "primary";
  return null;
}
function transientServerError(text) {
  return /\(HTTP (500|502|503|504)\)|\bHTTP (500|502|503|504)\b/.test(text);
}
function safeToRepeat(args) {
  const at = args.findIndex((a) => a === "-X" || a === "--method");
  const method = at >= 0 ? (args[at + 1] ?? "GET").toUpperCase() : args.some((a) => ["-f", "-F", "--field", "--raw-field", "--input"].includes(a)) ? "POST" : "GET";
  return method !== "POST";
}
function notFound(e) {
  const said = e instanceof Error ? e.message : String(e);
  return rateLimited(said) === null && /HTTP 404|\bNot Found\b|\b404\b/.test(said);
}
var GitHubError = class extends Error {
  constructor(path2, detail) {
    super(`GitHub request failed: ${path2}
${detail}`);
    this.path = path2;
    this.detail = detail;
    this.name = "GitHubError";
  }
  path;
  detail;
};
function parseConditional(raw) {
  const text = raw.replace(/\r\n/g, "\n");
  const split = text.indexOf("\n\n");
  const head = split < 0 ? text : text.slice(0, split);
  const body = split < 0 ? "" : text.slice(split + 2).trim();
  const lines = head.split("\n");
  const status = Number(/\s(\d{3})\s?/.exec(lines[0] ?? "")?.[1] ?? 0);
  const header = (name) => {
    const want = `${name.toLowerCase()}:`;
    for (const l of lines.slice(1)) {
      if (l.toLowerCase().startsWith(want)) return l.slice(want.length).trim();
    }
    return void 0;
  };
  const etag = header("etag");
  const poll = Number(header("x-poll-interval") ?? NaN);
  return {
    status,
    ...etag === void 0 ? {} : { etag },
    ...Number.isFinite(poll) && poll > 0 ? { pollAfter: poll } : {},
    // A 304 has no body, and a 200 whose body will not parse is a response we
    // cannot use — treat it as nothing new rather than crashing the loop.
    ...status === 200 && body !== "" ? (() => {
      try {
        return { body: JSON.parse(body) };
      } catch {
        return {};
      }
    })() : {}
  };
}
var QUOTA_FLOOR = 400;
var GitHub = class {
  constructor(opts) {
    this.opts = opts;
  }
  opts;
  /**
   * Wait until the hour has room again, when it has next to none. Reading
   * `rate_limit` does not count against it. Never fails: a limit that cannot
   * be read is not waited for, and the work that follows says what is wrong.
   */
  async waitForQuota(floor = QUOTA_FLOOR) {
    const sleep = this.opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    try {
      const { resources } = await this.get("rate_limit");
      const { remaining, reset } = resources.core;
      if (remaining >= floor) return `${remaining} requests left this hour`;
      const ms = Math.min(Math.max(0, reset * 1e3 - Date.now()) + 5e3, 366e4);
      process.stdout.write(`${remaining} requests left; waiting ${Math.round(ms / 1e3)}s for the reset
`);
      await sleep(ms);
      return "the limit has reset";
    } catch (e) {
      return `the rate limit could not be read: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`;
    }
  }
  /** The `owner/repo` this client acts on. */
  get repo() {
    return this.opts.repo;
  }
  /** Mint/resolve the current GitHub token (Factory App installation token or env token). */
  async accessToken() {
    return (await this.env())["GH_TOKEN"] ?? process.env["GITHUB_TOKEN"];
  }
  /** Waits already spent on the rate limit, so many calls cannot each wait the whole allowance. */
  waits = [];
  mirror;
  /** The data ref read over git, or null when this client reads it through the API. */
  gitData() {
    if (this.mirror !== void 0) return this.mirror;
    const env = process.env;
    const inActions = env["GITHUB_ACTIONS"] === "true" && env["VITEST"] === void 0 && env["BSF_DATA_OVER_GIT"] !== "0";
    const url = this.opts.gitRemote ?? (inActions ? `${env["GITHUB_SERVER_URL"] ?? "https://github.com"}/${this.opts.repo}.git` : void 0);
    this.mirror = url === void 0 ? null : new GitData({ url, token: async () => (await this.env())["GH_TOKEN"] ?? env["GITHUB_TOKEN"] });
    return this.mirror;
  }
  /** Git could not be used: read through the API for the rest of this process. */
  dropGitData(why) {
    this.mirror = null;
    process.stderr.write(`reading the data ref over git failed, so it is read through the API: ${why}
`);
  }
  /**
   * Run `gh`, and when GitHub says the rate limit is spent, wait for it and
   * try again rather than failing halfway through a change. A busy factory
   * can spend an installation's 5,000 calls in an hour; a brainstorm that had
   * posted its question and then could not record it asked it twice, and the
   * conversation died. The reset time comes from `rate_limit`, which does not
   * count against the limit.
   */
  async exec(args, input, maxBuffer) {
    const set = process.env["BSF_RATE_LIMIT_WAIT_SEC"] ?? "";
    const budget = this.opts.rateLimitWaitMs ?? (set !== "" && Number.isFinite(Number(set)) ? Number(set) * 1e3 : process.env["GITHUB_ACTIONS"] === "true" ? 15 * 6e4 : 0);
    const sleep = this.opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    let serverErrors = 0;
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await execWithInput("gh", args, {
          env: await this.env(),
          input,
          maxBuffer,
          ...this.opts.timeoutMs === void 0 ? {} : { timeoutMs: this.opts.timeoutMs }
        });
        return { stdout: String(r.stdout) };
      } catch (err) {
        const kind = rateLimited(errText(err));
        if (kind === null && serverErrors < 3 && transientServerError(errText(err)) && safeToRepeat(args)) {
          serverErrors += 1;
          const ms2 = 2e3 * 2 ** (serverErrors - 1);
          process.stderr.write(`GitHub answered with a server error; trying again in ${ms2 / 1e3}s (${serverErrors} of 3)
`);
          await sleep(ms2);
          attempt -= 1;
          continue;
        }
        const hourAgo = Date.now() - 36e5;
        const waited = this.waits.reduce((n, w) => n + (w.at > hourAgo ? w.ms : 0), 0);
        if (kind === null || waited >= budget || attempt >= 5) throw err;
        let ms = 6e4 * (attempt + 1);
        if (kind === "primary") {
          const reset = await execWithInput("gh", ["api", "rate_limit", "--jq", ".resources.core.reset"], { env: await this.env(), input: "", maxBuffer: 1024 }).then((r) => Number(String(r.stdout).trim())).catch(() => Number.NaN);
          if (Number.isFinite(reset)) ms = Math.max(1e3, reset * 1e3 - Date.now() + 2e3);
        }
        if (kind === "primary" && ms > budget - waited) throw err;
        ms = Math.min(ms, budget - waited);
        if (ms <= 0) throw err;
        process.stderr.write(`GitHub's ${kind} rate limit is spent; waiting ${Math.round(ms / 1e3)}s before trying again
`);
        this.waits.push({ at: Date.now(), ms });
        await sleep(ms);
      }
    }
  }
  async env() {
    const env = { ...process.env };
    const token = this.opts.tokenFrom === void 0 ? this.opts.token : await this.opts.tokenFrom();
    if (token !== void 0) env["GH_TOKEN"] = token;
    return env;
  }
  /** GET a REST path, paginating when asked. */
  async get(path2, { paginate = false } = {}) {
    const args = ["api", path2];
    if (paginate) args.push("--paginate", "--slurp");
    try {
      const { stdout: stdout2 } = await this.exec(args, "", 64 * 1024 * 1024);
      const parsed = JSON.parse(String(stdout2));
      if (paginate && Array.isArray(parsed)) {
        return parsed.flat();
      }
      return parsed;
    } catch (err) {
      throw new GitHubError(path2, errText(err));
    }
  }
  /**
   * GET with an ETag, so an unchanged resource costs nothing.
   *
   * GitHub's own guidance: "Making a conditional request does not count
   * against your primary rate limit if a 304 response is returned." That is
   * what makes watching a conversation viable. Polling an issue's comments
   * every two seconds would be 1,800 requests an hour against a 1,000-an-hour
   * budget; conditionally, only the polls that find a new comment cost
   * anything, and each of those is a real turn. The cost becomes proportional
   * to what happened rather than to how closely you watched.
   *
   * `gh api -i` prints the response headers before the body, which is the only
   * way to read an ETag back through the CLI. A 304 has no body.
   */
  async getConditional(path2, etag) {
    const args = ["api", "-i", path2];
    if (etag !== void 0 && etag !== "") args.push("-H", `If-None-Match: ${etag}`);
    try {
      const { stdout: stdout2 } = await this.exec(args, "", 64 * 1024 * 1024);
      return parseConditional(String(stdout2));
    } catch (err) {
      const out = err.stdout;
      if (out !== void 0 && out !== null) {
        const res = parseConditional(out.toString());
        if (res.status === 304) return res;
      }
      if (/\bHTTP 304\b/.test(errText(err))) return { status: 304, ...etag === void 0 || etag === "" ? {} : { etag } };
      throw new GitHubError(path2, errText(err));
    }
  }
  /** POST, PATCH or PUT a REST path with a JSON body. */
  async send(method, path2, body) {
    const args = ["api", "-X", method, path2];
    if (body !== void 0) args.push("--input", "-");
    try {
      const { stdout: stdout2 } = await this.exec(args, body === void 0 ? "" : JSON.stringify(body), 16 * 1024 * 1024);
      const text = String(stdout2).trim();
      return text === "" ? {} : JSON.parse(text);
    } catch (err) {
      throw new GitHubError(path2, errText(err));
    }
  }
  get base() {
    return `repos/${this.opts.repo}`;
  }
  /* ------------------------------------------------------------- pull requests */
  /**
   * Mark a draft PR ready for review. REST has no endpoint for it, so this is
   * the one GraphQL call the runner makes.
   */
  async markReady(number) {
    const pr = await this.pull(number);
    if (!pr.draft || pr.node_id === void 0) return;
    await this.send("POST", "graphql", {
      query: "mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } } }",
      variables: { id: pr.node_id }
    });
  }
  /** Put a pull request back into draft. REST has no endpoint for this either. */
  async markDraft(number) {
    const pr = await this.pull(number);
    if (pr.draft || pr.node_id === void 0) return;
    await this.send("POST", "graphql", {
      query: "mutation($id: ID!) { convertPullRequestToDraft(input: { pullRequestId: $id }) { pullRequest { isDraft } } }",
      variables: { id: pr.node_id }
    });
  }
  async pull(number) {
    return this.get(`${this.base}/pulls/${number}`);
  }
  async pullFiles(number) {
    return this.get(`${this.base}/pulls/${number}/files?per_page=100`, { paginate: true });
  }
  async pullReviews(number) {
    return this.get(`${this.base}/pulls/${number}/reviews?per_page=100`, { paginate: true });
  }
  /* --------------------------------------------------------------- check runs */
  /** The check runs on a commit: name and conclusion, which is what the gates record. */
  async checkRunsFor(sha) {
    const r = await this.get(
      `${this.base}/commits/${sha}/check-runs?per_page=100`
    );
    return r.check_runs.map((c) => ({ name: c.name, conclusion: c.conclusion }));
  }
  /** Report a gate's verdict as a check run, which is what a required check reads. */
  async reportCheck(opts) {
    await this.send("POST", `${this.base}/check-runs`, {
      name: opts.name,
      head_sha: opts.headSha,
      ...opts.conclusion === "pending" ? { status: "in_progress" } : { status: "completed", conclusion: opts.conclusion, completed_at: (/* @__PURE__ */ new Date()).toISOString() },
      output: {
        title: opts.title,
        // GitHub caps the summary at 65535 characters.
        summary: opts.summary.slice(0, 65e3),
        ...opts.text === void 0 ? {} : { text: opts.text.slice(0, 65e3) }
      }
    });
  }
  /* ---------------------------------------------------------------- dispatches */
  /**
   * Start a workflow. With no ref, it runs on the repository's default branch.
   *
   * Seven callers used to pass a literal "main", so on any repository whose
   * default branch is anything else every dispatch the factory made failed.
   */
  async dispatchWorkflow(workflow, ref, inputs) {
    const on = ref ?? await this.defaultBranch();
    await this.send("POST", `${this.base}/actions/workflows/${workflow}/dispatches`, { ref: on, inputs });
  }
  /* ------------------------------------------------------------------ contents */
  /** Read a file at a ref. The gates read policy.yaml from the default branch. */
  async fileAtRef(path2, ref) {
    try {
      const res = await this.get(
        `${this.base}/contents/${encodeURI(path2)}?ref=${encodeURIComponent(ref)}`
      );
      if (res.content === void 0) return null;
      return Buffer.from(res.content, res.encoding ?? "base64").toString("utf8");
    } catch {
      return null;
    }
  }
  /**
   * Whether setup has finished: its PR, which adds the sandbox manifest, is
   * on the default branch. No only when GitHub says the file is not there.
   * Any other failure is thrown: read as "not yet", a spent rate limit told
   * a factory long since set up that its work waits for the setup PR.
   */
  async setupFinished() {
    const branch = await this.defaultBranch();
    try {
      await this.get(`${this.base}/contents/.factory/sandbox/manifest.json?ref=${encodeURIComponent(branch)}`);
      return true;
    } catch (e) {
      if (notFound(e)) return false;
      throw e;
    }
  }
  async defaultBranch() {
    const r = await this.get(this.base);
    return r.default_branch;
  }
  async openPull(opts) {
    return this.send(`POST`, `${this.base}/pulls`, {
      title: opts.title,
      head: opts.head,
      base: opts.base,
      body: opts.body
    });
  }
  /** The signed-in user, for recording who contributed. */
  async viewer() {
    try {
      const r = await this.get("user");
      return r.login ?? null;
    } catch {
      return null;
    }
  }
};
function errText(err) {
  const e = err;
  return (e.stderr ?? e.stdout ?? e.message ?? String(err)).toString().trim();
}

// src/lib/app-token.ts
import { createSign } from "node:crypto";
var API = "https://api.github.com";
function b64url(data) {
  return Buffer.from(data).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}
function appJwt(issuer, privateKeyPem, now = /* @__PURE__ */ new Date()) {
  const iat = Math.floor(now.getTime() / 1e3) - 60;
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = b64url(JSON.stringify({ iat, exp: iat + 540, iss: issuer }));
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${payload}`);
  return `${header}.${payload}.${b64url(signer.sign(privateKeyPem))}`;
}
async function mintInstallationToken(issuer, privateKeyPem, repo, permissions, fetchFn = fetch) {
  const jwt = appJwt(issuer, privateKeyPem);
  const headers = { authorization: `Bearer ${jwt}`, accept: "application/vnd.github+json", "user-agent": "bsf-live" };
  const inst = await fetchFn(`${API}/repos/${repo}/installation`, { headers });
  if (!inst.ok) throw new Error(`the App is not installed on ${repo} (HTTP ${inst.status})`);
  const { id } = await inst.json();
  const name = repo.split("/")[1] ?? repo;
  const res = await fetchFn(`${API}/app/installations/${id}/access_tokens`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ repositories: [name], permissions })
  });
  if (!res.ok) throw new Error(`could not mint a token for ${repo} (HTTP ${res.status})`);
  const body = await res.json();
  return { token: body.token, expiresAt: new Date(body.expires_at) };
}
function tokenSource(mint, now = () => /* @__PURE__ */ new Date()) {
  let current = null;
  return async () => {
    if (current === null || current.expiresAt.getTime() - now().getTime() < 10 * 60 * 1e3) current = await mint();
    return current.token;
  };
}

// src/lib/schema.ts
var import__ = __toESM(require__(), 1);
var import_ajv_formats = __toESM(require_dist(), 1);
import { readFileSync, readdirSync } from "node:fs";
import { join as join2, dirname } from "node:path";
import { fileURLToPath } from "node:url";
var Ajv2020 = typeof import__.default === "function" ? import__.default : import__.default.default;
var addFormats = typeof import_ajv_formats.default === "function" ? import_ajv_formats.default : import_ajv_formats.default.default;
var here = dirname(fileURLToPath(import.meta.url));
function findSchemaDir(start) {
  let dir = start;
  for (let i = 0; i < 8; i++) {
    const candidate = join2(dir, "schema");
    try {
      if (readdirSync(candidate).some((f) => f === "_common.json")) return candidate;
    } catch {
    }
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  throw new Error(`schema directory not found above ${start}`);
}
var SCHEMA_DIR = findSchemaDir(here);
var SCHEMA_NAMES = [
  "factory",
  "policy",
  "sandbox",
  "guardrails",
  "state",
  "chat",
  "work-item",
  "run",
  "live"
];
var RAISED = {
  factory: 3,
  sandbox: 2,
  guardrails: 2,
  "work-item": 2,
  run: 2,
  live: 2
};
var SCHEMA_MAJOR = Object.freeze(
  Object.fromEntries(SCHEMA_NAMES.map((n) => [n, RAISED[n] ?? 1]))
);
var SURFACE_FILE = "SURFACE.json";
function isSchemaFile(file) {
  return file.endsWith(".json") && file !== SURFACE_FILE;
}
function buildAjv() {
  const ajv2 = new Ajv2020({ allErrors: true, strict: true });
  addFormats(ajv2);
  const files = readdirSync(SCHEMA_DIR).filter(isSchemaFile);
  for (const file of files) {
    const doc = JSON.parse(readFileSync(join2(SCHEMA_DIR, file), "utf8"));
    ajv2.addSchema(doc, file);
  }
  return ajv2;
}
var ajvSingleton;
function ajv() {
  ajvSingleton ??= buildAjv();
  return ajvSingleton;
}
var validators = /* @__PURE__ */ new Map();
function validatorFor(name) {
  const cached = validators.get(name);
  if (cached) return cached;
  const got = ajv().getSchema(`${name}.json`);
  if (!got) throw new Error(`schema ${name}.json is not registered`);
  validators.set(name, got);
  return got;
}
function format(errors) {
  return (errors ?? []).map((e) => ({
    keyword: e.keyword,
    params: e.params,
    path: e.instancePath === "" ? "/" : e.instancePath,
    message: `${e.message ?? "invalid"}${e.params && Object.keys(e.params).length > 0 ? ` (${JSON.stringify(e.params)})` : ""}`
  }));
}
function validate(name, doc) {
  const v = validatorFor(name);
  if (v(doc)) return { ok: true };
  return { ok: false, errors: format(v.errors) };
}
function checkSchemaTag(name, doc) {
  if (typeof doc !== "object" || doc === null) {
    return { ok: false, errors: [{ path: "/", message: "not an object" }] };
  }
  const tag = doc.schema;
  if (typeof tag !== "string") {
    return { ok: false, errors: [{ path: "/schema", message: "missing schema tag" }] };
  }
  const [tagName, major] = tag.split("/");
  if (tagName !== name) {
    return { ok: false, errors: [{ path: "/schema", message: `expected ${name}/<major>, got ${tag}` }] };
  }
  const known = SCHEMA_MAJOR[name];
  if (Number(major) !== known) {
    return {
      ok: false,
      errors: [{ path: "/schema", message: `unknown major ${major}; this runner reads ${name}/${known}` }]
    };
  }
  return { ok: true };
}
var SchemaError = class extends Error {
  constructor(schemaName, failures) {
    super(
      `${schemaName} is invalid:
` + failures.map((f) => `  ${f.path}: ${f.message}`).join("\n")
    );
    this.schemaName = schemaName;
    this.failures = failures;
    this.name = "SchemaError";
  }
  schemaName;
  failures;
};
function assertValid(name, doc) {
  const tag = checkSchemaTag(name, doc);
  if (!tag.ok) throw new SchemaError(name, tag.errors);
  const res = validate(name, doc);
  if (!res.ok) throw new SchemaError(name, res.errors);
  return doc;
}

// src/commands/schema-freeze.ts
import { readFileSync as readFileSync2, readdirSync as readdirSync2, writeFileSync } from "node:fs";
import { join as join3 } from "node:path";
var BOUNDS = ["minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems"];
var TIGHTENS_UPWARD = /* @__PURE__ */ new Set(["minimum", "minLength", "minItems"]);
function surfaceOf(node) {
  if (typeof node !== "object" || node === null || Array.isArray(node)) return null;
  const n = node;
  const out = {};
  if (typeof n["type"] === "string") out["type"] = n["type"];
  else if (Array.isArray(n["type"])) out["type"] = [...n["type"]].sort().join("|");
  if (typeof n["properties"] === "object" && n["properties"] !== null) {
    out["properties"] = Object.keys(n["properties"]).sort();
  }
  if (Array.isArray(n["required"])) out["required"] = [...n["required"]].sort();
  if (typeof n["additionalProperties"] === "boolean") out["additionalProperties"] = n["additionalProperties"];
  if (Array.isArray(n["enum"])) {
    out["enum"] = n["enum"].map((v) => JSON.stringify(v) ?? "undefined").sort();
  }
  if (n["const"] !== void 0) out["const"] = JSON.stringify(n["const"]);
  if (typeof n["pattern"] === "string") out["pattern"] = n["pattern"];
  if (typeof n["$ref"] === "string") out["ref"] = n["$ref"];
  for (const b of BOUNDS) if (typeof n[b] === "number") out[b] = n[b];
  return Object.keys(out).length === 0 ? null : out;
}
function surfaceForDocument(doc) {
  const nodes = {};
  const walk = (node, pointer) => {
    if (typeof node !== "object" || node === null) return;
    if (Array.isArray(node)) {
      node.forEach((child, i) => walk(child, `${pointer}/${i}`));
      return;
    }
    const s = surfaceOf(node);
    if (s !== null) nodes[pointer === "" ? "/" : pointer] = s;
    for (const [key, child] of Object.entries(node)) {
      if (key === "enum" || key === "const" || key === "examples") continue;
      walk(child, `${pointer}/${escapePointer(key)}`);
    }
  };
  walk(doc, "");
  return nodes;
}
function escapePointer(key) {
  return key.replace(/~/g, "~0").replace(/\//g, "~1");
}
function surfaceForDirectory(dir) {
  const out = {};
  for (const file of readdirSync2(dir).filter(isSchemaFile).sort()) {
    out[file] = surfaceForDocument(JSON.parse(readFileSync2(join3(dir, file), "utf8")));
  }
  return out;
}
function compareSurface(frozen, live) {
  const drift = [];
  const add = (file, pointer, kind, what) => void drift.push({ file, pointer: pointer === "/" ? "/" : pointer, kind, what });
  for (const [file, frozenNodes] of Object.entries(frozen)) {
    const liveNodes = live[file];
    if (liveNodes === void 0) {
      add(file, "/", "breaking", "the schema file is gone");
      continue;
    }
    for (const [pointer, was] of Object.entries(frozenNodes)) {
      const now = liveNodes[pointer];
      if (now === void 0) {
        add(file, pointer, "breaking", "the node is gone");
        continue;
      }
      compareNode(file, pointer, was, now, add);
    }
    for (const pointer of Object.keys(liveNodes)) {
      if (frozenNodes[pointer] === void 0) add(file, pointer, "additive", "new node");
    }
  }
  for (const file of Object.keys(live)) {
    if (frozen[file] === void 0) add(file, "/", "additive", "new schema file");
  }
  const explained = drift.filter((d) => d.what === "property removed" || d.what === "new property").map((d) => `${d.file}${d.pointer}`);
  return drift.filter((d) => {
    if (d.what !== "the node is gone" && d.what !== "new node") return true;
    const key = `${d.file}${d.pointer}`;
    return !explained.some((e) => key === e || key.startsWith(`${e}/`));
  });
}
function compareNode(file, pointer, was, now, add) {
  if (was.type !== now.type) {
    add(file, pointer, "breaking", `type was ${was.type ?? "unset"}, is ${now.type ?? "unset"}`);
  }
  if (was.ref !== now.ref) {
    add(file, pointer, "breaking", `$ref was ${was.ref ?? "unset"}, is ${now.ref ?? "unset"}`);
  }
  if (was.pattern !== now.pattern) {
    add(file, pointer, "breaking", "pattern changed");
  }
  if (was.const !== now.const) {
    add(file, pointer, "breaking", `const was ${was.const ?? "unset"}, is ${now.const ?? "unset"}`);
  }
  const at = pointer === "/" ? "" : pointer;
  for (const gone of (was.properties ?? []).filter((p) => !(now.properties ?? []).includes(p))) {
    add(file, `${at}/properties/${gone}`, "breaking", "property removed");
  }
  for (const fresh of (now.properties ?? []).filter((p) => !(was.properties ?? []).includes(p))) {
    add(file, `${at}/properties/${fresh}`, "additive", "new property");
  }
  for (const req of (now.required ?? []).filter((r) => !(was.required ?? []).includes(r))) {
    add(file, pointer, "breaking", `\`${req}\` became required`);
  }
  for (const opt of (was.required ?? []).filter((r) => !(now.required ?? []).includes(r))) {
    add(file, pointer, "additive", `\`${opt}\` is no longer required`);
  }
  if (was.additionalProperties !== now.additionalProperties) {
    const closed = now.additionalProperties === false;
    add(
      file,
      pointer,
      closed ? "breaking" : "additive",
      `additionalProperties was ${String(was.additionalProperties)}, is ${String(now.additionalProperties)}`
    );
  }
  if (was.enum !== void 0 || now.enum !== void 0) {
    const before = was.enum ?? [];
    const after = now.enum ?? [];
    if (was.enum !== void 0 && now.enum === void 0) {
      add(file, pointer, "additive", "enum removed, so more values are legal");
    } else if (was.enum === void 0) {
      add(file, pointer, "breaking", "enum added where any value used to be legal");
    } else {
      for (const gone of before.filter((v) => !after.includes(v))) {
        add(file, pointer, "breaking", `enum member \`${gone}\` removed`);
      }
      for (const fresh of after.filter((v) => !before.includes(v))) {
        add(file, pointer, "widening", `enum member \`${fresh}\` added`);
      }
    }
  }
  for (const b of BOUNDS) {
    const before = was[b];
    const after = now[b];
    if (before === after) continue;
    if (before === void 0) {
      add(file, pointer, "breaking", `${b} added (${String(after)})`);
    } else if (after === void 0) {
      add(file, pointer, "additive", `${b} removed`);
    } else {
      const tighter = TIGHTENS_UPWARD.has(b) ? after > before : after < before;
      add(
        file,
        pointer,
        tighter ? "breaking" : "additive",
        `${b} was ${before}, is ${after}`
      );
    }
  }
}
function tagIn(surface, file) {
  const raw = surface[file]?.["/properties/schema"]?.const;
  if (raw === void 0) return null;
  try {
    const m = /^([a-z-]+)\/(\d+)$/.exec(JSON.parse(raw));
    return m === null ? null : { name: m[1], major: Number(m[2]) };
  } catch {
    return null;
  }
}
function uncoveredBreaking(frozen, live, drift) {
  return drift.filter((d) => {
    if (d.kind !== "breaking") return false;
    const was = tagIn(frozen, d.file);
    const now = tagIn(live, d.file);
    if (was === null || now === null || was.name !== now.name || now.major <= was.major) return true;
    return false;
  });
}
function readFrozen(path2) {
  return JSON.parse(readFileSync2(path2, "utf8"));
}
function writeFrozen(path2, surface, frozenAt, major = 1) {
  const doc = {
    frozen_at: frozenAt,
    schema_major: major,
    note: "The shape of every schema at the frozen major. `bsf schema-surface --check` compares the live schemas against this and fails on a breaking change. Regenerate with `bsf schema-surface --freeze` only alongside an additive change, or alongside a major bump of the factory.",
    surface
  };
  writeFileSync(path2, `${JSON.stringify(doc, null, 2)}
`);
}

// src/work/work-loop.ts
import { execFileSync as execFileSync4 } from "node:child_process";
import { existsSync as existsSync10, mkdirSync as mkdirSync8, readdirSync as readdirSync3, readFileSync as readFileSync9, rmSync as rmSync8, statSync, writeFileSync as writeFileSync10 } from "node:fs";
import { extname, join as join17 } from "node:path";
import { tmpdir as tmpdir7 } from "node:os";

// ../node_modules/@bsf/shared/dist/spend.js
function budgetAllowance(b) {
  const mult = b.pipeline === "product_work" || b.pipeline === "conflict" ? b.hardStopPct / 100 : 1;
  const monthlyRemaining = Math.max(0, b.monthlyCapUsd * mult - b.monthlySpentUsd);
  const itemRemaining = Math.max(0, b.perItemCapUsd - b.itemSpentUsd);
  const raw = Math.min(monthlyRemaining, itemRemaining, b.stepCapUsd ?? Number.POSITIVE_INFINITY);
  return Math.round(raw * 100) / 100;
}

// ../node_modules/@bsf/shared/dist/spec.js
function formatSpecBlock(id, spec) {
  const cand = spec.candidates === 2 ? ":c2" : "";
  return [
    `<!-- bsf:spec:${id}:v${spec.version}:${spec.pipeline}${cand} -->`,
    `### ${spec.title}`,
    "",
    spec.spec_markdown.trim(),
    `<!-- /bsf:spec -->`
  ].join("\n");
}
function parseSlashCommand(text) {
  const first = text.trim().split(/\r?\n/)[0]?.trim() ?? "";
  if (/^\/retry\b/i.test(first))
    return { kind: "retry" };
  if (/^\/stop\b/i.test(first))
    return { kind: "stop" };
  if (/^\/approve\b/i.test(first)) {
    const candidates = /\b2x\b|\btournament\b/i.test(first) ? 2 : void 0;
    return candidates === void 0 ? { kind: "approve" } : { kind: "approve", candidates };
  }
  return null;
}
function renderGateBadges(gates) {
  const icon = (v) => {
    switch (v) {
      case "pass":
        return "PASS";
      case "fail":
        return "FAIL";
      case "blocked":
        return "BLOCKED";
      case "skip":
        return "SKIP";
    }
  };
  return [
    `**Static:** ${icon(gates.static)}`,
    `**Formal:** ${icon(gates.formal)}`,
    `**Prose:** ${icon(gates.prose)}`,
    `**Verifier:** ${icon(gates.verifier)}`
  ].join(" \xB7 ");
}

// src/lib/ids.ts
import { randomBytes } from "node:crypto";
var ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
var TIME_CHARS = 10;
var RANDOM_CHARS = 16;
function ulid(now = Date.now(), random = randomBytes(10)) {
  if (!Number.isFinite(now) || now < 0) throw new Error(`invalid timestamp: ${now}`);
  if (random.length < 10) throw new Error("a ULID needs 10 random bytes");
  let time = "";
  let t = Math.floor(now);
  for (let i = TIME_CHARS - 1; i >= 0; i--) {
    time = ALPHABET[t % 32] + time;
    t = Math.floor(t / 32);
  }
  let bits = 0n;
  for (const b of random.slice(0, 10)) bits = bits << 8n | BigInt(b);
  let rand = "";
  for (let i = 0; i < RANDOM_CHARS; i++) {
    rand = ALPHABET[Number(bits & 31n)] + rand;
    bits >>= 5n;
  }
  return time + rand;
}

// src/harness/index.ts
import { execFileSync as execFileSync2, spawnSync as spawnSync2 } from "node:child_process";
import { appendFileSync as appendFileSync2, existsSync as existsSync5 } from "node:fs";
import { homedir as homedir2 } from "node:os";
import { delimiter, join as join12 } from "node:path";

// src/harness/drivers/antigravity.ts
import { mkdirSync as mkdirSync2, mkdtempSync as mkdtempSync2, rmSync as rmSync2, writeFileSync as writeFileSync3 } from "node:fs";
import { tmpdir as tmpdir2 } from "node:os";
import { join as join5 } from "node:path";

// src/harness/common.ts
import { spawn as spawn2 } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, writeFileSync as writeFileSync2 } from "node:fs";
import { join as join4 } from "node:path";
import { gzipSync } from "node:zlib";

// src/lib/redact.ts
function redactValues(text, secrets) {
  let out = text;
  const values = [...new Set(secrets)].filter((v) => v.length >= 6).sort((a, b) => b.length - a.length);
  for (const v of values) out = out.split(v).join("[redacted]");
  return out;
}

// src/harness/common.ts
var BLOCKED_ENV_PREFIXES = [
  "GITHUB_",
  "ACTIONS_",
  "RUNNER_",
  "FACTORY_",
  "AWS_",
  "AZURE_",
  "GOOGLE_",
  "STRIPE_",
  "OPENAI_",
  "ANTHROPIC_",
  "NPM_TOKEN",
  "GH_TOKEN",
  "CLAUDE_CODE_OAUTH_",
  "CODEX_AUTH_",
  "OPENROUTER_",
  "XAI_",
  "DEEPSEEK_",
  "MISTRAL_",
  "GROQ_",
  "TOGETHER_",
  "FIREWORKS_",
  "CEREBRAS_",
  "GEMINI_"
];
var BLOCKED_ENV_EXACT = /* @__PURE__ */ new Set([
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "DYLD_INSERT_LIBRARIES",
  "NODE_OPTIONS",
  "PYTHONPATH",
  "RUBYOPT",
  "PERL5OPT",
  "BASH_ENV",
  "ENV",
  "PROMPT_COMMAND"
]);
function buildCleanSubprocessEnv(opts) {
  const src = opts.baseEnv ?? process.env;
  const out = {};
  for (const [k, v] of Object.entries(src)) {
    if (v === void 0) continue;
    const upper = k.toUpperCase();
    if (BLOCKED_ENV_EXACT.has(upper)) continue;
    if (BLOCKED_ENV_PREFIXES.some((p) => upper.startsWith(p))) continue;
    out[k] = v;
  }
  if (!opts.preserveHome) {
    out["HOME"] = opts.homeDir;
    out["USERPROFILE"] = opts.homeDir;
    out["XDG_CONFIG_HOME"] = join4(opts.homeDir, ".config");
    out["XDG_CACHE_HOME"] = join4(opts.homeDir, ".cache");
  }
  out["BSF_OUT_DIR"] = opts.outDir;
  if (opts.allowEnv) {
    for (const [k, v] of Object.entries(opts.allowEnv)) {
      if (v !== "") out[k] = v;
    }
  }
  return out;
}
function exportTrajectoryGz(events) {
  const jsonl = events.map((e) => JSON.stringify(e)).join("\n") + (events.length ? "\n" : "");
  return gzipSync(Buffer.from(jsonl, "utf8"));
}
function parseGenericJsonEvent(rawLine, role, turn, secrets) {
  const trimmed = rawLine.trim();
  if (!trimmed.startsWith("{")) return null;
  let obj;
  try {
    obj = JSON.parse(trimmed);
  } catch {
    return null;
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const type = typeof obj["type"] === "string" ? obj["type"] : "";
  const sessionId = typeof obj["session_id"] === "string" ? obj["session_id"] : typeof obj["thread_id"] === "string" ? obj["thread_id"] : typeof obj["sessionID"] === "string" ? obj["sessionID"] : void 0;
  const costUsd = typeof obj["cost_usd"] === "number" ? obj["cost_usd"] : typeof obj["cost"] === "number" ? obj["cost"] : void 0;
  if (type.includes("tool") || type === "command_execution" || type === "item.started") {
    const item = obj["item"] ?? obj["part"] ?? obj;
    const rawTool = item["name"] ?? item["tool"] ?? item["type"];
    const toolName = typeof rawTool === "string" && rawTool.trim() ? rawTool : "tool";
    const rawDetail = typeof item["command"] === "string" ? item["command"] : typeof item["input"] === "string" ? item["input"] : item["input"] ? JSON.stringify(item["input"]) : typeof item["output"] === "string" ? item["output"] : "";
    const text = redactValues(rawDetail, secrets).slice(0, 600);
    return {
      ...sessionId ? { sessionId } : {},
      ...costUsd !== void 0 ? { costUsd } : {},
      event: { at: now, turn, role, kind: "tool_use", tool: toolName, text },
      live: { at: now, kind: "tool", tool: toolName, text: `${toolName}: ${text}`.slice(0, 400) }
    };
  }
  const candidateText = typeof obj["result"] === "string" ? obj["result"] : typeof obj["text"] === "string" ? obj["text"] : typeof obj["response"] === "string" ? obj["response"] : typeof obj["content"] === "string" ? obj["content"] : obj["part"] && typeof obj["part"]["text"] === "string" ? String(obj["part"]["text"]) : obj["item"] && typeof obj["item"]["text"] === "string" ? String(obj["item"]["text"]) : void 0;
  if (candidateText) {
    const clean = redactValues(candidateText, secrets);
    return {
      ...sessionId ? { sessionId } : {},
      ...costUsd !== void 0 ? { costUsd } : {},
      textDelta: clean,
      event: { at: now, turn, role, kind: "text", text: clean.slice(0, 4e3) },
      live: { at: now, kind: "text", text: clean.slice(0, 400) }
    };
  }
  if (sessionId || costUsd !== void 0) {
    return { ...sessionId ? { sessionId } : {}, ...costUsd !== void 0 ? { costUsd } : {} };
  }
  return null;
}
function boundPromptForArgv(prompt, outDir, maxBytes = 32768) {
  const needsFile = Buffer.byteLength(prompt, "utf8") > maxBytes || process.platform === "win32" && /[\r\n"&|<>^%]/.test(prompt);
  if (!needsFile) return prompt;
  mkdirSync(outDir, { recursive: true });
  const promptPath = join4(outDir, "prompt.md");
  writeFileSync2(promptPath, prompt, "utf8");
  return `Read and follow the complete instructions in ${promptPath} (all sections, constraints, and required output format).`;
}
function quoteForCmd(arg) {
  return /^[A-Za-z0-9_\-.:=/\\]+$/.test(arg) ? arg : `"${arg.replace(/"/g, '""')}"`;
}
async function spawnJsonlHarness(opts) {
  mkdirSync(opts.runOpts.homeDir, { recursive: true });
  mkdirSync(opts.runOpts.outDir, { recursive: true });
  mkdirSync(join4(opts.runOpts.outDir, "media"), { recursive: true });
  const steerFile = join4(opts.runOpts.outDir, "steer.md");
  const seenSteerIds = /* @__PURE__ */ new Set();
  const deliveredSteers = [];
  const events = [];
  let turn = 1;
  let spentUsd = opts.runOpts.initialSpentUsd ?? 0;
  let sessionId = opts.runOpts.resumeSessionId ?? null;
  const textChunks = [];
  const rawLines = [];
  let steerTimer;
  if (opts.runOpts.pollSteer) {
    steerTimer = setInterval(() => {
      void opts.runOpts.pollSteer().then(async (notes) => {
        for (const n of notes) {
          if (seenSteerIds.has(n.id)) continue;
          seenSteerIds.add(n.id);
          deliveredSteers.push(n.note);
          const cleanNote = redactValues(n.note, opts.secrets);
          if (!existsSync(steerFile)) writeFileSync2(steerFile, "# Live owner notes\n\n", "utf8");
          appendFileSync(steerFile, `- ${cleanNote}
`, "utf8");
          const at = (/* @__PURE__ */ new Date()).toISOString();
          events.push({ at, turn, role: opts.runOpts.role, kind: "steer", text: cleanNote });
          opts.runOpts.onLiveEvent?.({ at, kind: "steer", text: `Owner note delivered: ${cleanNote}` }, spentUsd);
          await opts.runOpts.onSteerDelivered?.(n);
        }
      }).catch(() => void 0);
    }, 5e3);
    steerTimer.unref();
  }
  return new Promise((resolveOut) => {
    const useShell = process.platform === "win32" && !/[\\/]/.test(opts.bin) && !opts.bin.toLowerCase().endsWith(".exe");
    const child = spawn2(opts.bin, useShell ? opts.args.map(quoteForCmd) : [...opts.args], {
      cwd: opts.cwd,
      env: opts.env,
      stdio: [opts.stdinText ? "pipe" : "ignore", "pipe", "pipe"],
      shell: useShell,
      detached: process.platform !== "win32"
    });
    if (opts.stdinText && child.stdin) {
      child.stdin.on("error", () => {
      });
      child.stdin.write(opts.stdinText);
      child.stdin.end();
    }
    let stdoutBuf = "";
    let stderr = "";
    let timedOut = false;
    let finished = false;
    const killChild = () => {
      try {
        if (process.platform !== "win32" && child.pid) {
          process.kill(-child.pid, "SIGTERM");
          setTimeout(() => {
            try {
              if (child.pid) process.kill(-child.pid, "SIGKILL");
            } catch {
            }
          }, 5e3).unref();
        } else {
          child.kill("SIGTERM");
          setTimeout(() => child.kill("SIGKILL"), 5e3).unref();
        }
      } catch {
        child.kill("SIGTERM");
      }
    };
    if (opts.runOpts.signal?.aborted) {
      killChild();
    } else {
      opts.runOpts.signal?.addEventListener("abort", killChild, { once: true });
    }
    const timer = setTimeout(() => {
      timedOut = true;
      killChild();
    }, opts.runOpts.timeoutMs ?? 60 * 60 * 1e3);
    const handleLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      const parsed = parseGenericJsonEvent(trimmed, opts.runOpts.role, turn, opts.secrets);
      if (parsed) {
        if (parsed.sessionId) sessionId = parsed.sessionId;
        if (parsed.costUsd !== void 0) spentUsd = parsed.costUsd;
        if (parsed.event) {
          events.push(parsed.event);
          turn++;
        }
        if (parsed.live) opts.runOpts.onLiveEvent?.(parsed.live, spentUsd);
        if (parsed.textDelta) textChunks.push(parsed.textDelta);
      } else {
        rawLines.push(redactValues(trimmed, opts.secrets));
      }
    };
    child.stdout?.on("data", (d) => {
      stdoutBuf += d.toString("utf8");
      let nl = stdoutBuf.indexOf("\n");
      while (nl !== -1) {
        handleLine(stdoutBuf.slice(0, nl));
        stdoutBuf = stdoutBuf.slice(nl + 1);
        nl = stdoutBuf.indexOf("\n");
      }
    });
    child.stderr?.on("data", (d) => {
      stderr += redactValues(d.toString("utf8"), opts.secrets);
    });
    const finish = (exitCode) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      opts.runOpts.signal?.removeEventListener("abort", killChild);
      if (steerTimer) clearInterval(steerTimer);
      if (stdoutBuf.trim()) handleLine(stdoutBuf);
      const finalText = textChunks.length > 0 ? textChunks.join("\n").trim() : rawLines.join("\n").trim();
      resolveOut({
        exitCode,
        sessionId,
        finalText,
        stderr,
        timedOut,
        spentUsd,
        deliveredSteers,
        trajectory: events,
        trajectoryGz: exportTrajectoryGz(events)
      });
    };
    child.on("close", (code) => finish(code ?? (timedOut ? 124 : 1)));
    child.on("error", (err) => {
      stderr += err.message;
      finish(1);
    });
  });
}
function classifyHarnessError(driver, text) {
  if (/credit balance is too low/i.test(text)) {
    return driver === "claude-code" ? "Anthropic API credit balance is too low. Top up billing or switch to a subscription harness with `./.factory/bin/bsf connect`." : "Provider API credit balance is too low. Top up billing or run `./.factory/bin/bsf connect` to switch providers.";
  }
  if (/token.*expired|token.*revoked|oauth.*revoked|failed to authenticate|refresh_token|invalid_grant|unauthorized|authentication required|not logged in/i.test(text)) {
    if (driver === "codex") return "Your Codex login expired or was rotated. Run `codex login` (ideally with an isolated CODEX_HOME) and `./.factory/bin/bsf connect --refresh`, or switch to an OPENAI_API_KEY.";
    if (driver === "claude-code") return "Your Claude Code token was revoked or expired. Run `claude setup-token` in your terminal to mint a 1-year cloud token and save it with `gh secret set FACTORY_HARNESS_AUTH`, then retry.";
    if (driver === "antigravity") return "Antigravity is not authenticated on this runner. Log in locally on a self-hosted runner or configure GEMINI_API_KEY via `./.factory/bin/bsf connect`.";
    if (driver === "copilot") return "GitHub Copilot authentication failed. For org repos enable `copilot-requests: write`; for personal repos save a fine-grained PAT (Copilot Requests permission) in `FACTORY_HARNESS_AUTH`.";
    return "Harness authentication failed. Run `./.factory/bin/bsf connect` to verify your API key.";
  }
  if (/rate limit|usage limit|quota exceeded|too many requests|429/i.test(text)) {
    return `The ${driver} usage or rate limit was reached. Wait for your quota window to reset and re-run, or switch providers via \`./.factory/bin/bsf connect\`.`;
  }
  return null;
}

// src/harness/drivers/antigravity.ts
var antigravityDriver = {
  id: "antigravity",
  binaryName: "agy",
  installCommand: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
  async runSession(resolved, opts) {
    const isSelfHostedSub = resolved.auth === "self_hosted" || resolved.auth === "subscription";
    const allowEnv = { ...opts.extraEnv ?? {} };
    if (!isSelfHostedSub && resolved.authSecret) {
      allowEnv["GEMINI_API_KEY"] = resolved.authSecret;
      const cfgDir = join5(opts.homeDir, ".gemini", "antigravity-cli");
      mkdirSync2(cfgDir, { recursive: true });
      writeFileSync3(join5(cfgDir, "settings.json"), `${JSON.stringify({ modelProvider: "gemini" }, null, 2)}
`, "utf8");
    }
    const env = buildCleanSubprocessEnv({
      homeDir: opts.homeDir,
      outDir: opts.outDir,
      preserveHome: isSelfHostedSub,
      allowEnv
    });
    const combinedPrompt = opts.systemPrompt ? `${opts.systemPrompt}

---

${opts.prompt}` : opts.prompt;
    const argPrompt = boundPromptForArgv(combinedPrompt, opts.outDir);
    const timeoutSec = Math.max(30, Math.round((opts.timeoutMs ?? 60 * 60 * 1e3) / 1e3));
    const args = [
      "-p",
      argPrompt,
      ...argPrompt === combinedPrompt ? [] : ["--add-dir", opts.outDir],
      "--output-format",
      "stream-json",
      ...opts.readOnly ? ["--mode", "plan"] : ["--mode", "accept-edits", "--dangerously-skip-permissions"],
      "--print-timeout",
      `${timeoutSec}s`,
      ...opts.model ? ["--model", opts.model] : []
    ];
    const out = await spawnJsonlHarness({
      bin: "agy",
      args,
      cwd: opts.workspaceDir,
      env,
      runOpts: opts,
      secrets: [resolved.authSecret, ...opts.forbiddenSecrets ?? []].filter(Boolean)
    });
    return {
      ...out,
      spentUsd: isSelfHostedSub ? 0 : out.spentUsd
    };
  },
  async runOneShot(resolved, opts) {
    const scratch = mkdtempSync2(join5(tmpdir2(), "bsf-agy-oneshot-"));
    try {
      const res = await this.runSession(resolved, {
        role: "chief_of_staff",
        model: opts.model,
        prompt: opts.userPrompt,
        systemPrompt: opts.systemPrompt,
        workspaceDir: opts.cwd ?? scratch,
        homeDir: join5(scratch, "home"),
        outDir: join5(scratch, "out"),
        budgetUsd: 1,
        readOnly: true,
        timeoutMs: opts.timeoutMs ?? 9e4
      });
      if (res.exitCode !== 0 && !res.finalText) {
        throw new Error(`Antigravity one-shot failed (exit ${res.exitCode}): ${res.stderr.slice(0, 300)}`);
      }
      return res.finalText.trim();
    } finally {
      rmSync2(scratch, { recursive: true, force: true });
    }
  }
};

// src/harness/drivers/claude-code.ts
import { mkdtempSync as mkdtempSync3, rmSync as rmSync4 } from "node:fs";
import { tmpdir as tmpdir3 } from "node:os";
import { join as join7 } from "node:path";

// src/isolate/agent-runner.ts
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes as randomBytes2 } from "node:crypto";
import { spawn as spawn3 } from "node:child_process";
import { existsSync as existsSync2, mkdirSync as mkdirSync3, readFileSync as readFileSync3, rmSync as rmSync3, symlinkSync, writeFileSync as writeFileSync4 } from "node:fs";
import { join as join6, resolve } from "node:path";
import { gunzipSync, gzipSync as gzipSync2 } from "node:zlib";
var BLOCKED_ENV_PREFIXES2 = [
  "GITHUB_",
  "ACTIONS_",
  "RUNNER_",
  "FACTORY_",
  "AWS_",
  "AZURE_",
  "GOOGLE_",
  "STRIPE_",
  "OPENAI_",
  "ANTHROPIC_",
  "NPM_TOKEN",
  "GH_TOKEN"
];
var BLOCKED_ENV_EXACT2 = /* @__PURE__ */ new Set([
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "DYLD_INSERT_LIBRARIES",
  "NODE_OPTIONS",
  "PYTHONPATH",
  "RUBYOPT",
  "PERL5OPT",
  "BASH_ENV",
  "ENV",
  "PROMPT_COMMAND"
]);
function buildAgentEnv(opts) {
  const src = opts.baseEnv ?? process.env;
  const out = {};
  for (const [k, v] of Object.entries(src)) {
    if (v === void 0) continue;
    const upper = k.toUpperCase();
    if (BLOCKED_ENV_EXACT2.has(upper)) continue;
    if (BLOCKED_ENV_PREFIXES2.some((p) => upper.startsWith(p))) continue;
    out[k] = v;
  }
  out["HOME"] = opts.homeDir;
  out["USERPROFILE"] = opts.homeDir;
  out["XDG_CONFIG_HOME"] = join6(opts.homeDir, ".config");
  out["XDG_CACHE_HOME"] = join6(opts.homeDir, ".cache");
  out["ANTHROPIC_BASE_URL"] = opts.proxyUrl;
  out["ANTHROPIC_API_KEY"] = opts.proxyToken;
  out["CLAUDE_CODE_DISABLE_1M_CONTEXT"] = "1";
  out["CLAUDE_CODE_MAX_OUTPUT_TOKENS"] = "32000";
  out["BSF_OUT_DIR"] = opts.outDir;
  if (opts.extraEnv) {
    for (const [k, v] of Object.entries(opts.extraEnv)) out[k] = v;
  }
  return out;
}
function assertCleanAgentEnv(env, forbiddenValues = []) {
  for (const [k, v] of Object.entries(env)) {
    const upper = k.toUpperCase();
    if (upper === "ANTHROPIC_API_KEY" && v.startsWith("bsf-tok-")) continue;
    if (upper === "ANTHROPIC_BASE_URL" && /^http:\/\/(127\.0\.0\.1|172\.|host\.docker\.internal)/.test(v)) continue;
    if (BLOCKED_ENV_EXACT2.has(upper)) throw new Error(`Forbidden env var leaked to agent: ${k}`);
    if (BLOCKED_ENV_PREFIXES2.some((p) => upper.startsWith(p))) throw new Error(`Forbidden host env var leaked to agent: ${k}`);
    for (const secret of forbiddenValues) {
      if (secret.length >= 6 && v.includes(secret)) {
        throw new Error(`Forbidden secret value leaked into agent env var ${k}`);
      }
    }
  }
}
function ensureCanonicalWorkspaceLink(targetDir, canonicalLinkPath) {
  const absTarget = resolve(targetDir);
  const absLink = resolve(canonicalLinkPath);
  if (absTarget === absLink) return absLink;
  mkdirSync3(resolve(absLink, ".."), { recursive: true });
  if (existsSync2(absLink)) rmSync3(absLink, { recursive: true, force: true });
  symlinkSync(absTarget, absLink, process.platform === "win32" ? "junction" : "dir");
  return absLink;
}
async function runAgentSession(opts) {
  mkdirSync3(opts.homeDir, { recursive: true });
  mkdirSync3(opts.outDir, { recursive: true });
  mkdirSync3(join6(opts.outDir, "media"), { recursive: true });
  const env = buildAgentEnv({
    homeDir: opts.homeDir,
    proxyUrl: opts.proxyUrl,
    proxyToken: opts.proxyToken,
    outDir: opts.outDir,
    ...opts.extraEnv ? { extraEnv: opts.extraEnv } : {}
  });
  assertCleanAgentEnv(env, opts.forbiddenSecrets);
  const claudeArgs = [
    "-p",
    "--model",
    opts.model,
    "--output-format",
    "stream-json",
    "--verbose",
    "--settings",
    "{}",
    "--dangerously-skip-permissions"
  ];
  if (opts.systemPrompt) {
    if (Buffer.byteLength(opts.systemPrompt, "utf8") > 32768) {
      const sysPath = join6(opts.outDir, "system-prompt.md");
      writeFileSync4(sysPath, opts.systemPrompt, "utf8");
      const effectiveSysPath = opts.useDockerImage && process.platform === "linux" ? "/out/system-prompt.md" : sysPath;
      claudeArgs.push("--append-system-prompt-file", effectiveSysPath);
    } else {
      claudeArgs.push("--append-system-prompt", opts.systemPrompt);
    }
  }
  if (opts.resumeSessionId) claudeArgs.push("--resume", opts.resumeSessionId);
  let bin = opts.claudeBin ?? "claude";
  let args = claudeArgs;
  const cwd = opts.workspaceDir;
  if (!opts.useDockerImage && /\.(m?js)$/i.test(bin) && existsSync2(bin)) {
    args = [bin, ...claudeArgs];
    bin = process.execPath;
  }
  if (opts.useDockerImage && process.platform === "linux") {
    bin = "docker";
    const mountMode = opts.readOnly ? "ro" : "rw";
    const dockerEnvArgs = [];
    for (const [k, v] of Object.entries(env)) {
      if (k === "HOME" || k === "USERPROFILE") continue;
      dockerEnvArgs.push("-e", `${k}=${v}`);
    }
    args = [
      "run",
      "-i",
      "--rm",
      "--add-host=host.docker.internal:host-gateway",
      "-e",
      "HOME=/home/bsf",
      "-v",
      `${resolve(opts.workspaceDir)}:/workspace:${mountMode}`,
      "-v",
      `${resolve(opts.homeDir)}:/home/bsf:rw`,
      "-v",
      `${resolve(opts.outDir)}:/out:rw`,
      "-w",
      "/workspace",
      ...dockerEnvArgs,
      opts.useDockerImage,
      opts.claudeBin ?? "claude",
      ...claudeArgs
    ];
  }
  return await new Promise((resolveRun) => {
    const child = spawn3(bin, args, {
      cwd,
      env: bin === "docker" ? process.env : env,
      stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32"
    });
    let stdoutBuf = "";
    let stderr = "";
    let sessionId = opts.resumeSessionId ?? null;
    let finalText = "";
    let timedOut = false;
    let finished = false;
    const killChild = () => {
      try {
        if (process.platform !== "win32" && child.pid) {
          process.kill(-child.pid, "SIGTERM");
          setTimeout(() => {
            try {
              if (child.pid) process.kill(-child.pid, "SIGKILL");
            } catch {
            }
          }, 3e3).unref();
        } else {
          child.kill("SIGTERM");
          setTimeout(() => {
            try {
              child.kill("SIGKILL");
            } catch {
            }
          }, 3e3).unref();
        }
      } catch {
        try {
          child.kill("SIGKILL");
        } catch {
        }
      }
    };
    const resolveOnce = (result) => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener("abort", killChild);
      resolveRun(result);
    };
    if (opts.signal?.aborted) {
      killChild();
    } else {
      opts.signal?.addEventListener("abort", killChild, { once: true });
    }
    child.stdin.on("error", () => {
    });
    child.stdin.write(opts.prompt, "utf8");
    child.stdin.end();
    const timer = opts.timeoutMs ? setTimeout(() => {
      timedOut = true;
      killChild();
    }, opts.timeoutMs) : void 0;
    child.stdout.on("data", (chunk) => {
      stdoutBuf += chunk.toString("utf8");
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const ev = JSON.parse(line);
          if (typeof ev.session_id === "string" && ev.session_id.length > 0) sessionId = ev.session_id;
          if (ev.type === "result" && typeof ev.result === "string") finalText = ev.result;
          if (ev.type === "assistant" && Array.isArray(ev.message?.content)) {
            const text = ev.message.content.filter((b) => b.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n");
            if (text) finalText = text;
          }
        } catch {
          finalText += (finalText ? "\n" : "") + line;
        }
      }
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    child.on("close", (code) => {
      if (stdoutBuf.trim()) {
        try {
          const ev = JSON.parse(stdoutBuf);
          if (typeof ev.session_id === "string") sessionId = ev.session_id;
          if (typeof ev.result === "string") finalText = ev.result;
        } catch {
          finalText += (finalText ? "\n" : "") + stdoutBuf.trim();
        }
      }
      resolveOnce({ exitCode: code ?? (timedOut ? 124 : 1), sessionId, finalText, stderr, timedOut });
    });
    child.on("error", (err) => {
      resolveOnce({ exitCode: 1, sessionId, finalText, stderr: `${stderr}
${err.message}`, timedOut });
    });
  });
}
function extractJsonObject(text) {
  const fenced = /```json\s*([\s\S]*?)```/i.exec(text);
  const candidates = [fenced?.[1], text.trim()].filter((s) => typeof s === "string" && s.length > 0);
  for (const raw of candidates) {
    try {
      const v = JSON.parse(raw);
      if (v !== null && typeof v === "object" && !Array.isArray(v)) return v;
    } catch {
      const start = raw.indexOf("{");
      const end = raw.lastIndexOf("}");
      if (start !== -1 && end > start) {
        try {
          const v = JSON.parse(raw.slice(start, end + 1));
          if (v !== null && typeof v === "object" && !Array.isArray(v)) return v;
        } catch {
        }
      }
    }
  }
  return null;
}
function readBuilderResult(outDir, fallbackText) {
  const file = join6(outDir, "result.json");
  let obj = null;
  if (existsSync2(file)) {
    try {
      obj = JSON.parse(readFileSync3(file, "utf8"));
    } catch {
      obj = null;
    }
  }
  obj ??= extractJsonObject(fallbackText);
  if (obj !== null) {
    return {
      complete: obj["complete"] === true,
      report: typeof obj["report"] === "string" && obj["report"].trim() !== "" ? obj["report"] : fallbackText.trim(),
      ...typeof obj["owner_setup_needed"] === "string" && obj["owner_setup_needed"].trim() !== "" ? { owner_setup_needed: obj["owner_setup_needed"].trim() } : {}
    };
  }
  return { complete: fallbackText.trim().length > 0, report: fallbackText.trim() || "Builder exited without a report." };
}
function readVerifierResult(outDir, fallbackText) {
  const file = join6(outDir, "result.json");
  let obj = null;
  if (existsSync2(file)) {
    try {
      obj = JSON.parse(readFileSync3(file, "utf8"));
    } catch {
      obj = null;
    }
  }
  obj ??= extractJsonObject(fallbackText);
  if (obj !== null) {
    const rawVerdict = obj["verdict"];
    const verdict = rawVerdict === "pass" || rawVerdict === "fail" || rawVerdict === "blocked" ? rawVerdict : "fail";
    const winner = obj["winner"] === "A" || obj["winner"] === "B" ? obj["winner"] : null;
    return {
      verdict,
      breakdown: typeof obj["breakdown"] === "string" && obj["breakdown"].trim() !== "" ? obj["breakdown"] : fallbackText.trim(),
      ...winner !== null ? { winner } : {},
      ...typeof obj["owner_setup_needed"] === "string" && obj["owner_setup_needed"].trim() !== "" ? { owner_setup_needed: obj["owner_setup_needed"].trim() } : {}
    };
  }
  return { verdict: "fail", breakdown: fallbackText.trim() || "Verifier exited without a structured verdict." };
}
function deriveSessionKey(keyMaterial) {
  return Buffer.from(hkdfSync("sha256", Buffer.from(keyMaterial, "utf8"), Buffer.from("bsf-session-salt-v1"), Buffer.from("bsf-session-aes256gcm"), 32));
}
function sealSessionBlob(rawJsonl, encryptWithSecret) {
  const gz = gzipSync2(rawJsonl, { level: 9 });
  if (!encryptWithSecret) return gz;
  const key = deriveSessionKey(encryptWithSecret);
  const iv = randomBytes2(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(gz), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([Buffer.from("BSFENC1\0", "ascii"), iv, tag, encrypted]);
}
function unsealSessionBlob(blob, decryptWithSecret) {
  const magic = blob.subarray(0, 8).toString("ascii");
  if (magic === "BSFENC1\0") {
    if (!decryptWithSecret) throw new Error("Session archive is encrypted and requires FACTORY_APP_PRIVATE_KEY to restore.");
    const key = deriveSessionKey(decryptWithSecret);
    const iv = blob.subarray(8, 20);
    const tag = blob.subarray(20, 36);
    const ciphertext = blob.subarray(36);
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return gunzipSync(Buffer.concat([decipher.update(ciphertext), decipher.final()]));
  }
  return gunzipSync(blob);
}

// src/proxy/anthropic-proxy.ts
import { createServer } from "node:http";
import { randomBytes as randomBytes3 } from "node:crypto";
import { writeFileSync as writeFileSync5 } from "node:fs";
import { gzipSync as gzipSync3 } from "node:zlib";

// src/lib/prices.ts
var rates = (input, cacheWrite5m, cacheWrite1h, cacheRead, output) => ({ input, cacheWrite5m, cacheWrite1h, cacheRead, output });
var LIMITS = { contextTokens: 1e6, maxOutputTokens: 128e3 };
var PRICES = {
  "claude-opus-5-5": { ...rates(4, 5, 8, 0.2, 20), ...LIMITS },
  "claude-sonnet-5-5": { ...rates(2, 2.5, 4, 0.1, 10), ...LIMITS },
  "claude-haiku-5-5": { ...rates(0.1, 0.125, 0.2, 0.01, 0.5), longOver: 1e5, long: rates(0.5, 0.625, 1, 0.05, 2.5), ...LIMITS },
  "claude-opus-5": { ...rates(5, 6.25, 10, 0.5, 25), ...LIMITS },
  "claude-sonnet-5": { ...rates(2, 2.5, 4, 0.2, 10), ...LIMITS }
};
function priceRequest(model, u) {
  const p = PRICES[model];
  if (p === void 0) return null;
  const prompt = u.tokensIn + u.cacheRead + u.cacheWrite + (u.cacheWrite1h ?? 0);
  const r = p.long !== void 0 && p.longOver !== void 0 && prompt > p.longOver ? p.long : p;
  return (u.tokensIn * r.input + u.tokensOut * r.output + u.cacheRead * r.cacheRead + u.cacheWrite * r.cacheWrite5m + (u.cacheWrite1h ?? 0) * r.cacheWrite1h) / 1e6;
}

// src/harness/claude-oauth.ts
var CLAUDE_OAUTH_BUNDLE_PREFIX = "bsf-claude-oauth:";
var CLAUDE_OAUTH_TOKEN_URL = "https://console.anthropic.com/v1/oauth/token";
var CLAUDE_OAUTH_CLIENT_ID = "9d1c250a-e61b-44d9-88ed-5944d1962f5e";
var REFRESH_SKEW_MS = 5 * 6e4;
function isClaudeOAuthSecret(secret) {
  return secret.startsWith("sk-ant-oat") || secret.startsWith(CLAUDE_OAUTH_BUNDLE_PREFIX);
}
function parseClaudeOAuthSecret(secret) {
  if (secret.startsWith("sk-ant-oat")) {
    return { accessToken: secret };
  }
  if (secret.startsWith(CLAUDE_OAUTH_BUNDLE_PREFIX)) {
    try {
      const json = Buffer.from(secret.slice(CLAUDE_OAUTH_BUNDLE_PREFIX.length), "base64").toString("utf8");
      const parsed = JSON.parse(json);
      if (typeof parsed.accessToken === "string" && parsed.accessToken.length > 0) {
        return {
          accessToken: parsed.accessToken,
          ...typeof parsed.refreshToken === "string" && parsed.refreshToken ? { refreshToken: parsed.refreshToken } : {},
          ...typeof parsed.expiresAt === "number" && Number.isFinite(parsed.expiresAt) ? { expiresAt: parsed.expiresAt } : {}
        };
      }
    } catch {
      return null;
    }
  }
  return null;
}
var ClaudeOAuthTokenManager = class {
  bundle;
  inflight = null;
  fetchImpl;
  onNewSecret;
  constructor(secret, opts) {
    const parsed = parseClaudeOAuthSecret(secret);
    this.bundle = parsed ?? { accessToken: secret };
    this.fetchImpl = opts?.fetchImpl ?? fetch;
    if (opts?.onNewSecret) this.onNewSecret = opts.onNewSecret;
    this.onNewSecret?.(this.bundle.accessToken);
    if (this.bundle.refreshToken) this.onNewSecret?.(this.bundle.refreshToken);
  }
  async getAccessToken(forceRefresh = false) {
    const needsRefresh = forceRefresh || this.bundle.expiresAt !== void 0 && Date.now() >= this.bundle.expiresAt - REFRESH_SKEW_MS;
    if (!needsRefresh || !this.bundle.refreshToken) {
      return this.bundle.accessToken;
    }
    if (this.inflight) return this.inflight;
    this.inflight = this.refreshNow().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }
  async refreshNow() {
    if (!this.bundle.refreshToken) return this.bundle.accessToken;
    const res = await this.fetchImpl(CLAUDE_OAUTH_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        grant_type: "refresh_token",
        refresh_token: this.bundle.refreshToken,
        client_id: CLAUDE_OAUTH_CLIENT_ID
      }),
      signal: AbortSignal.timeout(15e3)
    });
    if (!res.ok) {
      return this.bundle.accessToken;
    }
    const data = await res.json();
    if (typeof data.access_token === "string" && data.access_token.length > 0) {
      this.bundle.accessToken = data.access_token;
      this.onNewSecret?.(data.access_token);
    }
    if (typeof data.refresh_token === "string" && data.refresh_token.length > 0) {
      this.bundle.refreshToken = data.refresh_token;
      this.onNewSecret?.(data.refresh_token);
    }
    if (typeof data.expires_in === "number" && Number.isFinite(data.expires_in)) {
      this.bundle.expiresAt = Date.now() + data.expires_in * 1e3;
    }
    return this.bundle.accessToken;
  }
};

// src/proxy/anthropic-proxy.ts
var MAX_TOOL_OUTPUT_BYTES = 32 * 1024;
var DEFAULT_UPSTREAM = "https://api.anthropic.com";
function truncateUtf8(text, maxBytes) {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return text;
  return `${buf.subarray(0, maxBytes).toString("utf8")}
...[truncated ${buf.length - maxBytes} bytes]`;
}
function redactUnknown(val, secrets) {
  if (typeof val === "string") return redactValues(truncateUtf8(val, MAX_TOOL_OUTPUT_BYTES), secrets);
  if (Array.isArray(val)) return val.map((v) => redactUnknown(v, secrets));
  if (val !== null && typeof val === "object") {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = redactUnknown(v, secrets);
    }
    return out;
  }
  return val;
}
async function startAnthropicProxy(opts) {
  const token = `bsf-tok-${randomBytes3(16).toString("hex")}`;
  const upstream = (opts.upstreamBaseUrl ?? DEFAULT_UPSTREAM).replace(/\/+$/, "");
  const bindHost = opts.bindHost ?? "127.0.0.1";
  const fetchImpl = opts.fetchImpl ?? fetch;
  const secrets = [...opts.secrets ?? [], opts.realApiKey, token].filter((s) => s.length >= 6);
  const useOAuth = opts.authMode === "oauth" || isClaudeOAuthSecret(opts.realApiKey);
  const oauthManager = useOAuth ? new ClaudeOAuthTokenManager(opts.realApiKey, {
    fetchImpl,
    onNewSecret: (s) => {
      if (s.length >= 6 && !secrets.includes(s)) secrets.push(s);
    }
  }) : null;
  let spent = opts.initialSpentUsd ?? 0;
  let turnCount = 0;
  const events = [];
  const pendingSteers = [];
  const seenSteerIds = /* @__PURE__ */ new Set();
  const deliveredNotes = [];
  const emitLive = (kind, rawText, tool) => {
    const text = redactValues(rawText, secrets).slice(0, 600);
    opts.onLiveEvent?.({ at: (/* @__PURE__ */ new Date()).toISOString(), kind, text, ...tool ? { tool } : {} }, spent);
  };
  const writeBudgetFile = () => {
    if (!opts.budgetFile) return;
    const pct = opts.budgetUsd > 0 ? Math.min(100, Math.round(spent / opts.budgetUsd * 100)) : 100;
    try {
      writeFileSync5(opts.budgetFile, `Spent $${spent.toFixed(2)} of $${opts.budgetUsd.toFixed(2)} limit (${pct}%)
`, "utf8");
    } catch {
    }
  };
  writeBudgetFile();
  let pollTimer;
  const refreshSteers = async () => {
    if (!opts.pollSteer) return;
    try {
      const notes = await opts.pollSteer();
      for (const n of notes) {
        if (!seenSteerIds.has(n.id)) {
          seenSteerIds.add(n.id);
          pendingSteers.push(n);
        }
      }
    } catch {
    }
  };
  if (opts.pollSteer) {
    pollTimer = setInterval(() => void refreshSteers(), 4e3);
    pollTimer.unref();
  }
  const recordUsage = (model, u) => {
    const usage = {
      tokensIn: u.tokensIn ?? 0,
      tokensOut: u.tokensOut ?? 0,
      cacheRead: u.cacheRead ?? 0,
      cacheWrite: u.cacheWrite ?? 0,
      ...u.cacheWrite1h !== void 0 ? { cacheWrite1h: u.cacheWrite1h } : {}
    };
    const cost = priceRequest(model, usage) ?? 0;
    if (cost > 0 || usage.tokensIn > 0 || usage.tokensOut > 0) {
      spent = Math.round((spent + cost) * 1e6) / 1e6;
      events.push({
        at: (/* @__PURE__ */ new Date()).toISOString(),
        turn: turnCount,
        role: opts.role,
        kind: "usage",
        tokens_in: usage.tokensIn,
        tokens_out: usage.tokensOut,
        cache_read: usage.cacheRead,
        cache_write: usage.cacheWrite,
        cost_usd: cost
      });
      writeBudgetFile();
    }
  };
  const handleRequest = async (req, res) => {
    const suppliedKey = (typeof req.headers["x-api-key"] === "string" ? req.headers["x-api-key"] : "") || (typeof req.headers["authorization"] === "string" ? req.headers["authorization"].replace(/^Bearer\s+/i, "") : "");
    if (suppliedKey !== token) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "Invalid proxy token." } }));
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const rawBody = Buffer.concat(chunks);
    const reqPath = req.url ?? "/";
    const isMessages = req.method === "POST" && reqPath.split("?")[0] === "/v1/messages";
    if (isMessages && opts.billingMode !== "subscription" && opts.budgetUsd - spent <= 0.01) {
      emitLive("error", `Factory budget cap reached ($${spent.toFixed(2)} / $${opts.budgetUsd.toFixed(2)}).`);
      res.writeHead(429, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          type: "error",
          error: {
            type: "rate_limit_error",
            message: `Factory budget cap reached ($${spent.toFixed(2)} of $${opts.budgetUsd.toFixed(2)}).`
          }
        })
      );
      return;
    }
    let forwardBody = rawBody;
    let modelName = "";
    let isStreaming = false;
    if (isMessages && rawBody.length > 0) {
      turnCount++;
      await refreshSteers();
      try {
        const parsed = JSON.parse(rawBody.toString("utf8"));
        modelName = typeof parsed.model === "string" ? parsed.model : "";
        isStreaming = parsed.stream === true;
        const msgs = Array.isArray(parsed.messages) ? parsed.messages : [];
        const last = msgs[msgs.length - 1];
        if (last && last.role === "user" && Array.isArray(last.content)) {
          const hasToolResult = last.content.some((b) => b.type === "tool_result");
          for (const block of last.content) {
            if (block.type === "tool_result") {
              const rawContent = typeof block.content === "string" ? block.content : JSON.stringify(block.content ?? "");
              events.push({
                at: (/* @__PURE__ */ new Date()).toISOString(),
                turn: turnCount,
                role: opts.role,
                kind: "tool_result",
                text: redactValues(truncateUtf8(rawContent, MAX_TOOL_OUTPUT_BYTES), secrets),
                is_error: block.is_error === true
              });
            }
          }
          if (hasToolResult && pendingSteers.length > 0) {
            const batch = pendingSteers.splice(0, pendingSteers.length);
            for (const s of batch) {
              last.content.push({ type: "text", text: `[Live note from repo owner while you are working]: ${s.note}` });
              deliveredNotes.push(s.note);
              events.push({ at: (/* @__PURE__ */ new Date()).toISOString(), turn: turnCount, role: opts.role, kind: "steer", text: redactValues(s.note, secrets) });
              emitLive("steer", `Owner note delivered: ${s.note}`);
              await opts.onSteerDelivered?.(s);
            }
            forwardBody = Buffer.from(JSON.stringify(parsed), "utf8");
          }
        }
      } catch {
      }
    }
    const outHeaders = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === void 0) continue;
      const lower = k.toLowerCase();
      if (lower === "host" || lower === "content-length" || lower === "x-api-key" || lower === "authorization" || lower === "connection") continue;
      outHeaders[k] = Array.isArray(v) ? v.join(", ") : v;
    }
    if (useOAuth && oauthManager) {
      const accessToken = await oauthManager.getAccessToken();
      outHeaders["authorization"] = `Bearer ${accessToken}`;
      const existingBeta = outHeaders["anthropic-beta"] ?? "";
      if (!existingBeta.includes("oauth-2025-04-20")) {
        outHeaders["anthropic-beta"] = existingBeta ? `${existingBeta},oauth-2025-04-20` : "oauth-2025-04-20";
      }
    } else {
      outHeaders["x-api-key"] = opts.realApiKey;
    }
    let upRes = await fetchImpl(`${upstream}${reqPath}`, {
      method: req.method ?? "POST",
      headers: outHeaders,
      ...req.method !== "GET" && req.method !== "HEAD" ? { body: new Uint8Array(forwardBody) } : {}
    });
    if (upRes.status === 401 && useOAuth && oauthManager) {
      const refreshed = await oauthManager.getAccessToken(true);
      outHeaders["authorization"] = `Bearer ${refreshed}`;
      upRes = await fetchImpl(`${upstream}${reqPath}`, {
        method: req.method ?? "POST",
        headers: outHeaders,
        ...req.method !== "GET" && req.method !== "HEAD" ? { body: new Uint8Array(forwardBody) } : {}
      });
    }
    const respHeaders = {};
    upRes.headers.forEach((v, k) => {
      const lower = k.toLowerCase();
      if (lower === "transfer-encoding" || lower === "content-encoding" || lower === "content-length") return;
      respHeaders[k] = v;
    });
    res.writeHead(upRes.status, respHeaders);
    if (!upRes.body) {
      res.end();
      return;
    }
    if (!isMessages || !upRes.ok) {
      res.end(Buffer.from(await upRes.arrayBuffer()));
      return;
    }
    if (!isStreaming) {
      const buf = Buffer.from(await upRes.arrayBuffer());
      res.end(buf);
      try {
        const json = JSON.parse(buf.toString("utf8"));
        if (json.usage) {
          recordUsage(json.model ?? modelName, {
            tokensIn: json.usage.input_tokens ?? 0,
            tokensOut: json.usage.output_tokens ?? 0,
            cacheRead: json.usage.cache_read_input_tokens ?? 0,
            cacheWrite: json.usage.cache_creation_input_tokens ?? 0
          });
        }
        for (const block of json.content ?? []) {
          if (block.type === "thinking" && typeof block.thinking === "string") {
            if (!opts.omitThinking) events.push({ at: (/* @__PURE__ */ new Date()).toISOString(), turn: turnCount, role: opts.role, kind: "thinking", text: redactValues(block.thinking, secrets) });
            emitLive("thinking", block.thinking.slice(0, 200));
          } else if (block.type === "text" && typeof block.text === "string") {
            events.push({ at: (/* @__PURE__ */ new Date()).toISOString(), turn: turnCount, role: opts.role, kind: "text", text: redactValues(block.text, secrets) });
            emitLive("text", block.text);
          } else if (block.type === "tool_use" && typeof block.name === "string") {
            events.push({ at: (/* @__PURE__ */ new Date()).toISOString(), turn: turnCount, role: opts.role, kind: "tool_use", tool: block.name, input: redactUnknown(block.input, secrets) });
            emitLive("tool", summarizeTool(block.name, block.input), block.name);
          }
        }
      } catch {
      }
      return;
    }
    const reader = upRes.body.getReader();
    const decoder = new TextDecoder();
    let sseBuf = "";
    let sseModel = modelName;
    let accUsage = { tokensIn: 0, tokensOut: 0, cacheRead: 0, cacheWrite: 0 };
    const blocks = /* @__PURE__ */ new Map();
    const processSseEvent = (rawEvent) => {
      const dataLines = rawEvent.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim());
      if (dataLines.length === 0) return;
      const payload = dataLines.join("\n");
      if (payload === "[DONE]") return;
      let ev;
      try {
        ev = JSON.parse(payload);
      } catch {
        return;
      }
      const evType = ev["type"];
      if (evType === "message_start") {
        const msg = ev["message"];
        if (typeof msg?.model === "string") sseModel = msg.model;
        if (msg?.usage) {
          accUsage = {
            tokensIn: msg.usage["input_tokens"] ?? 0,
            tokensOut: msg.usage["output_tokens"] ?? 0,
            cacheRead: msg.usage["cache_read_input_tokens"] ?? 0,
            cacheWrite: msg.usage["cache_creation_input_tokens"] ?? 0
          };
        }
      } else if (evType === "content_block_start") {
        const idx = Number(ev["index"] ?? 0);
        const cb = ev["content_block"];
        if (cb?.type) blocks.set(idx, { type: cb.type, ...cb.name ? { name: cb.name } : {}, text: "", inputJson: "" });
      } else if (evType === "content_block_delta") {
        const idx = Number(ev["index"] ?? 0);
        const delta = ev["delta"];
        const b = blocks.get(idx);
        if (!b || !delta) return;
        if (delta.type === "text_delta" && typeof delta.text === "string") {
          b.text += delta.text;
          emitLive("text", b.text);
        } else if (delta.type === "thinking_delta" && typeof delta.thinking === "string") {
          b.text += delta.thinking;
        } else if (delta.type === "input_json_delta" && typeof delta.partial_json === "string") {
          b.inputJson += delta.partial_json;
        }
      } else if (evType === "content_block_stop") {
        const idx = Number(ev["index"] ?? 0);
        const b = blocks.get(idx);
        if (!b) return;
        if (b.type === "thinking") {
          if (!opts.omitThinking) events.push({ at: (/* @__PURE__ */ new Date()).toISOString(), turn: turnCount, role: opts.role, kind: "thinking", text: redactValues(b.text, secrets) });
          emitLive("thinking", b.text.slice(0, 200));
        } else if (b.type === "text") {
          events.push({ at: (/* @__PURE__ */ new Date()).toISOString(), turn: turnCount, role: opts.role, kind: "text", text: redactValues(b.text, secrets) });
        } else if (b.type === "tool_use" && b.name) {
          let parsedInput = b.inputJson;
          try {
            parsedInput = b.inputJson ? JSON.parse(b.inputJson) : {};
          } catch {
          }
          events.push({ at: (/* @__PURE__ */ new Date()).toISOString(), turn: turnCount, role: opts.role, kind: "tool_use", tool: b.name, input: redactUnknown(parsedInput, secrets) });
          emitLive("tool", summarizeTool(b.name, parsedInput), b.name);
        }
      } else if (evType === "message_delta") {
        const u = ev["usage"];
        if (u && typeof u["output_tokens"] === "number") accUsage = { ...accUsage, tokensOut: u["output_tokens"] };
      }
    };
    try {
      for (; ; ) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          res.write(value);
          sseBuf += decoder.decode(value, { stream: true });
          const parts = sseBuf.split(/\r?\n\r?\n/);
          sseBuf = parts.pop() ?? "";
          for (const p of parts) processSseEvent(p);
        }
      }
      if (sseBuf.trim() !== "") processSseEvent(sseBuf);
      recordUsage(sseModel, accUsage);
    } finally {
      res.end();
    }
  };
  const server = createServer((req, res) => {
    void handleRequest(req, res).catch((err) => {
      if (!res.headersSent) {
        res.writeHead(502, { "content-type": "application/json" });
        res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: String(err) } }));
      } else {
        res.end();
      }
    });
  });
  await new Promise((resolve4, reject) => {
    server.once("error", reject);
    server.listen(0, bindHost, () => resolve4());
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr !== null ? addr.port : 0;
  return {
    url: `http://${bindHost}:${port}`,
    port,
    token,
    spentUsd: () => spent,
    turns: () => turnCount,
    deliveredSteers: () => [...deliveredNotes],
    trajectory: () => [...events],
    exportTrajectoryGz: () => {
      const jsonl = events.map((e) => JSON.stringify(e)).join("\n") + (events.length > 0 ? "\n" : "");
      return gzipSync3(Buffer.from(jsonl, "utf8"), { level: 9 });
    },
    close: async () => {
      if (pollTimer) clearInterval(pollTimer);
      server.closeAllConnections();
      await new Promise((resolve4) => server.close(() => resolve4()));
    }
  };
}
function summarizeTool(name, input) {
  if (input !== null && typeof input === "object") {
    const rec = input;
    const detail = typeof rec["command"] === "string" && rec["command"] || typeof rec["file_path"] === "string" && rec["file_path"] || typeof rec["path"] === "string" && rec["path"] || typeof rec["pattern"] === "string" && rec["pattern"] || typeof rec["query"] === "string" && rec["query"] || typeof rec["title"] === "string" && rec["title"] || "";
    if (detail) return `${name}: ${detail.slice(0, 120)}`;
  }
  return name;
}

// src/harness/drivers/claude-code.ts
var claudeCodeDriver = {
  id: "claude-code",
  binaryName: "claude",
  installCommand: "npm install -g @anthropic-ai/claude-code",
  async runSession(resolved, opts) {
    const isOAuth = resolved.auth === "subscription" || isClaudeOAuthSecret(resolved.authSecret);
    const proxy = await startAnthropicProxy({
      realApiKey: resolved.authSecret,
      authMode: isOAuth ? "oauth" : "api_key",
      billingMode: isOAuth ? "subscription" : "api",
      role: opts.role,
      budgetUsd: opts.budgetUsd,
      ...opts.initialSpentUsd !== void 0 ? { initialSpentUsd: opts.initialSpentUsd } : {},
      ...opts.forbiddenSecrets ? { secrets: opts.forbiddenSecrets } : {},
      ...opts.omitThinking !== void 0 ? { omitThinking: opts.omitThinking } : {},
      ...opts.budgetFile ? { budgetFile: opts.budgetFile } : {},
      ...opts.pollSteer ? { pollSteer: opts.pollSteer } : {},
      ...opts.onSteerDelivered ? { onSteerDelivered: opts.onSteerDelivered } : {},
      ...opts.onLiveEvent ? { onLiveEvent: opts.onLiveEvent } : {}
    });
    try {
      const out = await runAgentSession({
        role: opts.role,
        model: opts.model,
        prompt: opts.prompt,
        ...opts.systemPrompt ? { systemPrompt: opts.systemPrompt } : {},
        workspaceDir: opts.workspaceDir,
        homeDir: opts.homeDir,
        outDir: opts.outDir,
        proxyUrl: proxy.url,
        proxyToken: proxy.token,
        ...opts.resumeSessionId !== void 0 ? { resumeSessionId: opts.resumeSessionId } : {},
        ...opts.readOnly !== void 0 ? { readOnly: opts.readOnly } : {},
        ...opts.timeoutMs !== void 0 ? { timeoutMs: opts.timeoutMs } : {},
        ...opts.extraEnv ? { extraEnv: opts.extraEnv } : {},
        ...opts.signal ? { signal: opts.signal } : {},
        ...process.env["FACTORY_CLAUDE_BIN"] ? { claudeBin: process.env["FACTORY_CLAUDE_BIN"] } : {},
        forbiddenSecrets: [resolved.authSecret, ...opts.forbiddenSecrets ?? []].filter(Boolean)
      });
      return {
        exitCode: out.exitCode,
        sessionId: out.sessionId,
        finalText: out.finalText,
        stderr: out.stderr,
        timedOut: out.timedOut,
        spentUsd: proxy.spentUsd(),
        deliveredSteers: proxy.deliveredSteers(),
        trajectory: proxy.trajectory(),
        trajectoryGz: proxy.exportTrajectoryGz()
      };
    } finally {
      await proxy.close();
    }
  },
  async runOneShot(resolved, opts) {
    const isOAuth = resolved.auth === "subscription" || isClaudeOAuthSecret(resolved.authSecret);
    if (!isOAuth) {
      const res = await (opts.fetchImpl ?? fetch)("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": resolved.authSecret,
          "anthropic-version": "2023-06-01"
        },
        body: JSON.stringify({
          model: opts.model,
          max_tokens: opts.maxTokens ?? 4096,
          ...opts.systemPrompt ? { system: opts.systemPrompt } : {},
          messages: [{ role: "user", content: opts.userPrompt }]
        }),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 6e4)
      });
      if (!res.ok) throw new Error(`Anthropic Messages API failed with HTTP ${res.status}`);
      const body = await res.json();
      return (body.content ?? []).filter((b) => b.type === "text" && b.text).map((b) => b.text).join("\n").trim();
    }
    const scratch = mkdtempSync3(join7(tmpdir3(), "bsf-claude-oneshot-"));
    try {
      const res = await this.runSession(resolved, {
        role: "chief_of_staff",
        model: opts.model,
        prompt: opts.userPrompt,
        systemPrompt: opts.systemPrompt,
        workspaceDir: opts.cwd ?? scratch,
        homeDir: join7(scratch, "home"),
        outDir: join7(scratch, "out"),
        budgetUsd: 1,
        readOnly: true,
        timeoutMs: opts.timeoutMs ?? 9e4,
        forbiddenSecrets: [resolved.authSecret].filter(Boolean)
      });
      if (res.exitCode !== 0 && !res.finalText) {
        throw new Error(`Claude Code one-shot failed (exit ${res.exitCode}): ${res.stderr.slice(0, 300)}`);
      }
      return res.finalText.trim();
    } finally {
      rmSync4(scratch, { recursive: true, force: true });
    }
  }
};

// src/harness/drivers/codex.ts
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync as existsSync3, mkdirSync as mkdirSync4, mkdtempSync as mkdtempSync4, readFileSync as readFileSync4, rmSync as rmSync5, writeFileSync as writeFileSync6 } from "node:fs";
import { tmpdir as tmpdir4 } from "node:os";
import { join as join8 } from "node:path";
function extractCodexRefreshToken(jsonText) {
  try {
    const parsed = JSON.parse(jsonText);
    if (typeof parsed["refresh_token"] === "string" && parsed["refresh_token"]) return parsed["refresh_token"];
    const tokens = parsed["tokens"];
    if (tokens && typeof tokens["refresh_token"] === "string" && tokens["refresh_token"]) return tokens["refresh_token"];
    return null;
  } catch {
    return null;
  }
}
function detectRotatedCodexAuth(originalSecret, updatedJsonText) {
  const raw = originalSecret.trim();
  const originalJson = raw.startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8");
  const prev = extractCodexRefreshToken(originalJson);
  const next = extractCodexRefreshToken(updatedJsonText);
  if (!next || next === prev) return null;
  return Buffer.from(updatedJsonText, "utf8").toString("base64");
}
function maybeWriteBackRotatedCodexAuth(originalSecret, codexHome) {
  const repo = process.env["GITHUB_REPOSITORY"];
  if (!repo) return;
  const authPath = join8(codexHome, "auth.json");
  if (!existsSync3(authPath)) return;
  try {
    const updatedJson = readFileSync4(authPath, "utf8");
    const rotatedB64 = detectRotatedCodexAuth(originalSecret, updatedJson);
    if (!rotatedB64) return;
    const res = spawnSync("gh", ["secret", "set", "FACTORY_HARNESS_AUTH", "--repo", repo], {
      input: rotatedB64,
      stdio: ["pipe", "ignore", "ignore"],
      timeout: 2e4
    });
    if (res.status === 0) {
      process.stdout.write("Persisted rotated Codex refresh token back to FACTORY_HARNESS_AUTH.\n");
    } else {
      process.stderr.write("Note: Codex rotated its refresh token, but FACTORY_HARNESS_AUTH could not be updated automatically (ensure the Factory App has secrets: write permission).\n");
    }
  } catch {
  }
}
function prepareCodexAuth(resolved, codexHome) {
  mkdirSync4(codexHome, { recursive: true });
  const env = { CODEX_HOME: codexHome };
  if (resolved.auth === "subscription") {
    const raw = resolved.authSecret.trim();
    const jsonText = raw.startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8");
    const authPath = join8(codexHome, "auth.json");
    writeFileSync6(authPath, jsonText, "utf8");
    if (process.platform !== "win32") chmodSync(authPath, 384);
  } else if (resolved.authSecret) {
    env["OPENAI_API_KEY"] = resolved.authSecret;
  }
  return env;
}
var codexDriver = {
  id: "codex",
  binaryName: "codex",
  installCommand: "npm install -g @openai/codex",
  async runSession(resolved, opts) {
    const codexHome = mkdtempSync4(join8(tmpdir4(), "bsf-codex-auth-"));
    try {
      const authEnv = prepareCodexAuth(resolved, codexHome);
      const env = buildCleanSubprocessEnv({
        homeDir: opts.homeDir,
        outDir: opts.outDir,
        allowEnv: { ...authEnv, ...opts.extraEnv ?? {} }
      });
      const combinedPrompt = opts.systemPrompt ? `${opts.systemPrompt}

---

${opts.prompt}

(If \`${join8(opts.outDir, "steer.md")}\` appears while you work, read it for live notes from the repository owner.)` : opts.prompt;
      const args = [
        "exec",
        "--json",
        "--model",
        opts.model,
        "--ask-for-approval",
        "never",
        "--sandbox",
        opts.readOnly ? "read-only" : "workspace-write",
        "-"
      ];
      const out = await spawnJsonlHarness({
        bin: "codex",
        args,
        cwd: opts.workspaceDir,
        env,
        runOpts: opts,
        secrets: [resolved.authSecret, ...opts.forbiddenSecrets ?? []].filter(Boolean),
        stdinText: combinedPrompt
      });
      return {
        ...out,
        spentUsd: resolved.billingMode === "subscription" ? 0 : out.spentUsd
      };
    } finally {
      if (resolved.auth === "subscription" && resolved.authSecret) {
        maybeWriteBackRotatedCodexAuth(resolved.authSecret, codexHome);
      }
      rmSync5(codexHome, { recursive: true, force: true });
    }
  },
  async runOneShot(resolved, opts) {
    const scratch = mkdtempSync4(join8(tmpdir4(), "bsf-codex-oneshot-"));
    try {
      const res = await this.runSession(resolved, {
        role: "chief_of_staff",
        model: opts.model,
        prompt: opts.userPrompt,
        systemPrompt: opts.systemPrompt,
        workspaceDir: opts.cwd ?? scratch,
        homeDir: join8(scratch, "home"),
        outDir: join8(scratch, "out"),
        budgetUsd: 1,
        readOnly: true,
        timeoutMs: opts.timeoutMs ?? 9e4
      });
      if (res.exitCode !== 0 && !res.finalText) {
        throw new Error(`Codex one-shot failed (exit ${res.exitCode}): ${res.stderr.slice(0, 300)}`);
      }
      return res.finalText.trim();
    } finally {
      rmSync5(scratch, { recursive: true, force: true });
    }
  }
};

// src/harness/drivers/copilot.ts
import { mkdtempSync as mkdtempSync5, rmSync as rmSync6 } from "node:fs";
import { tmpdir as tmpdir5 } from "node:os";
import { join as join9 } from "node:path";
var copilotDriver = {
  id: "copilot",
  binaryName: "copilot",
  installCommand: "npm install -g @github/copilot",
  async runSession(resolved, opts) {
    const patToken = resolved.authSecret.trim();
    const ghToken = process.env["GITHUB_TOKEN"] || process.env["GH_TOKEN"] || "";
    const env = buildCleanSubprocessEnv({
      homeDir: opts.homeDir,
      outDir: opts.outDir,
      allowEnv: {
        ...patToken ? { COPILOT_GITHUB_TOKEN: patToken } : {},
        ...ghToken ? { GITHUB_TOKEN: ghToken } : {},
        ...opts.extraEnv ?? {}
      }
    });
    const combinedPrompt = opts.systemPrompt ? `${opts.systemPrompt}

---

${opts.prompt}` : opts.prompt;
    const argPrompt = boundPromptForArgv(combinedPrompt, opts.outDir);
    const maxCredits = resolved.config.max_ai_credits ?? 50;
    const args = [
      "-p",
      argPrompt,
      ...argPrompt === combinedPrompt ? [] : ["--add-dir", opts.outDir],
      "--model",
      opts.model,
      "--output-format",
      "json",
      "--silent",
      "--max-ai-credits",
      String(maxCredits),
      ...opts.readOnly ? [] : ["--allow-all-tools"]
    ];
    const out = await spawnJsonlHarness({
      bin: "copilot",
      args,
      cwd: opts.workspaceDir,
      env,
      runOpts: opts,
      secrets: [patToken, ghToken, ...opts.forbiddenSecrets ?? []].filter(Boolean)
    });
    return {
      ...out,
      spentUsd: 0
    };
  },
  async runOneShot(resolved, opts) {
    const scratch = mkdtempSync5(join9(tmpdir5(), "bsf-copilot-oneshot-"));
    try {
      const res = await this.runSession(resolved, {
        role: "chief_of_staff",
        model: opts.model,
        prompt: opts.userPrompt,
        systemPrompt: opts.systemPrompt,
        workspaceDir: opts.cwd ?? scratch,
        homeDir: join9(scratch, "home"),
        outDir: join9(scratch, "out"),
        budgetUsd: 1,
        readOnly: true,
        timeoutMs: opts.timeoutMs ?? 9e4
      });
      if (res.exitCode !== 0 && !res.finalText) {
        throw new Error(`Copilot CLI one-shot failed (exit ${res.exitCode}): ${res.stderr.slice(0, 300)}`);
      }
      return res.finalText.trim();
    } finally {
      rmSync6(scratch, { recursive: true, force: true });
    }
  }
};

// src/harness/drivers/opencode.ts
import { mkdirSync as mkdirSync5, mkdtempSync as mkdtempSync6, rmSync as rmSync7, writeFileSync as writeFileSync7 } from "node:fs";
import { tmpdir as tmpdir6 } from "node:os";
import { join as join10 } from "node:path";

// src/harness/providers.ts
var PROVIDER_PRESETS = [
  {
    id: "anthropic",
    label: "Anthropic (Claude Code)",
    defaultDriver: "claude-code",
    envVar: "ANTHROPIC_API_KEY",
    opencodePrefix: "anthropic",
    defaultModels: {
      chief_of_staff: "sonnet",
      builder: "opus",
      verifier: "sonnet",
      prose: "sonnet"
    },
    docsUrl: "https://console.anthropic.com/settings/keys"
  },
  {
    id: "openai",
    label: "OpenAI (Codex)",
    defaultDriver: "codex",
    envVar: "OPENAI_API_KEY",
    opencodePrefix: "openai",
    defaultModels: {
      chief_of_staff: "gpt-5.3-codex",
      builder: "gpt-5.3-codex",
      verifier: "gpt-5.3-codex",
      prose: "gpt-4.1-mini"
    },
    docsUrl: "https://platform.openai.com/api-keys"
  },
  {
    id: "gemini",
    label: "Google Gemini (AI Studio \u2014 free tier available)",
    defaultDriver: "antigravity",
    envVar: "GEMINI_API_KEY",
    opencodePrefix: "google",
    defaultModels: {
      chief_of_staff: "gemini-2.5-pro",
      builder: "gemini-2.5-pro",
      verifier: "gemini-2.5-flash",
      prose: "gemini-2.5-flash"
    },
    docsUrl: "https://aistudio.google.com/apikey"
  },
  {
    id: "github-copilot",
    label: "GitHub Copilot / Models (zero secrets \u2014 uses GITHUB_TOKEN)",
    defaultDriver: "copilot",
    envVar: "GITHUB_TOKEN",
    opencodePrefix: "github-copilot",
    defaultModels: {
      chief_of_staff: "claude-sonnet-4.5",
      builder: "claude-sonnet-4.5",
      verifier: "claude-sonnet-4.5",
      prose: "gpt-4.1-mini"
    },
    docsUrl: "https://github.com/settings/copilot"
  },
  {
    id: "openrouter",
    label: "OpenRouter (200+ models via one API key)",
    defaultDriver: "opencode",
    envVar: "OPENROUTER_API_KEY",
    opencodePrefix: "openrouter",
    defaultModels: {
      chief_of_staff: "anthropic/claude-sonnet-4.5",
      builder: "anthropic/claude-sonnet-4.5",
      verifier: "anthropic/claude-sonnet-4.5",
      prose: "google/gemini-2.5-flash"
    },
    docsUrl: "https://openrouter.ai/keys"
  },
  {
    id: "xai",
    label: "xAI (Grok)",
    defaultDriver: "opencode",
    envVar: "XAI_API_KEY",
    opencodePrefix: "xai",
    defaultModels: {
      chief_of_staff: "grok-4",
      builder: "grok-4",
      verifier: "grok-4",
      prose: "grok-3-mini"
    },
    docsUrl: "https://console.x.ai/"
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    defaultDriver: "opencode",
    envVar: "DEEPSEEK_API_KEY",
    opencodePrefix: "deepseek",
    defaultModels: {
      chief_of_staff: "deepseek-reasoner",
      builder: "deepseek-reasoner",
      verifier: "deepseek-chat",
      prose: "deepseek-chat"
    },
    docsUrl: "https://platform.deepseek.com/api_keys"
  },
  {
    id: "mistral",
    label: "Mistral AI",
    defaultDriver: "opencode",
    envVar: "MISTRAL_API_KEY",
    opencodePrefix: "mistral",
    defaultModels: {
      chief_of_staff: "devstral-medium",
      builder: "devstral-medium",
      verifier: "mistral-medium-latest",
      prose: "mistral-small-latest"
    },
    docsUrl: "https://console.mistral.ai/api-keys/"
  },
  {
    id: "groq",
    label: "Groq",
    defaultDriver: "opencode",
    envVar: "GROQ_API_KEY",
    opencodePrefix: "groq",
    defaultModels: {
      chief_of_staff: "llama-3.3-70b-versatile",
      builder: "llama-3.3-70b-versatile",
      verifier: "llama-3.3-70b-versatile",
      prose: "llama-3.1-8b-instant"
    },
    docsUrl: "https://console.groq.com/keys"
  },
  {
    id: "together",
    label: "Together AI",
    defaultDriver: "opencode",
    envVar: "TOGETHER_API_KEY",
    opencodePrefix: "togetherai",
    defaultModels: {
      chief_of_staff: "Qwen/Qwen3-Coder-480B-A35B-Instruct-FP8",
      builder: "Qwen/Qwen3-Coder-480B-A35B-Instruct-FP8",
      verifier: "deepseek-ai/DeepSeek-V3",
      prose: "meta-llama/Llama-3.3-70B-Instruct-Turbo"
    },
    docsUrl: "https://api.together.xyz/settings/api-keys"
  },
  {
    id: "fireworks",
    label: "Fireworks AI",
    defaultDriver: "opencode",
    envVar: "FIREWORKS_API_KEY",
    opencodePrefix: "fireworks",
    defaultModels: {
      chief_of_staff: "accounts/fireworks/models/qwen3-coder-480b-a35b-instruct",
      builder: "accounts/fireworks/models/qwen3-coder-480b-a35b-instruct",
      verifier: "accounts/fireworks/models/deepseek-v3",
      prose: "accounts/fireworks/models/llama-v3p3-70b-instruct"
    },
    docsUrl: "https://fireworks.ai/account/api-keys"
  },
  {
    id: "cerebras",
    label: "Cerebras",
    defaultDriver: "opencode",
    envVar: "CEREBRAS_API_KEY",
    opencodePrefix: "cerebras",
    defaultModels: {
      chief_of_staff: "qwen-3-coder-480b",
      builder: "qwen-3-coder-480b",
      verifier: "llama-3.3-70b",
      prose: "llama-3.1-8b"
    },
    docsUrl: "https://cloud.cerebras.ai/"
  },
  {
    id: "bedrock",
    label: "AWS Bedrock",
    defaultDriver: "opencode",
    envVar: "AWS_BEARER_TOKEN_BEDROCK",
    opencodePrefix: "amazon-bedrock",
    defaultModels: {
      chief_of_staff: "anthropic.claude-sonnet-4-5-20250929-v1:0",
      builder: "anthropic.claude-sonnet-4-5-20250929-v1:0",
      verifier: "anthropic.claude-sonnet-4-5-20250929-v1:0",
      prose: "anthropic.claude-3-5-haiku-20241022-v1:0"
    },
    docsUrl: "https://console.aws.amazon.com/bedrock/"
  },
  {
    id: "vertex",
    label: "Google Cloud Vertex AI",
    defaultDriver: "opencode",
    envVar: "GOOGLE_VERTEX_API_KEY",
    opencodePrefix: "google-vertex",
    defaultModels: {
      chief_of_staff: "gemini-2.5-pro",
      builder: "gemini-2.5-pro",
      verifier: "gemini-2.5-flash",
      prose: "gemini-2.5-flash"
    },
    docsUrl: "https://console.cloud.google.com/vertex-ai"
  },
  {
    id: "azure",
    label: "Azure OpenAI / Microsoft Foundry",
    defaultDriver: "opencode",
    envVar: "AZURE_OPENAI_API_KEY",
    opencodePrefix: "azure",
    defaultModels: {
      chief_of_staff: "gpt-5",
      builder: "gpt-5",
      verifier: "gpt-4.1",
      prose: "gpt-4.1-mini"
    },
    requiresBaseUrl: true,
    docsUrl: "https://ai.azure.com/"
  },
  {
    id: "custom-openai",
    label: "Custom OpenAI-Compatible (Ollama, vLLM, LiteLLM, Corporate Gateway)",
    defaultDriver: "opencode",
    envVar: "OPENAI_API_KEY",
    opencodePrefix: "custom-openai",
    defaultModels: {
      chief_of_staff: "gpt-4o",
      builder: "gpt-4o",
      verifier: "gpt-4o-mini",
      prose: "gpt-4o-mini"
    },
    requiresBaseUrl: true,
    docsUrl: "https://opencode.ai/docs/providers/"
  }
];
function findProviderPreset(id) {
  if (!id) return void 0;
  const norm = id.trim().toLowerCase();
  return PROVIDER_PRESETS.find((p) => p.id === norm);
}
function defaultProviderForDriver(driver) {
  switch (driver) {
    case "claude-code":
      return "anthropic";
    case "codex":
      return "openai";
    case "copilot":
      return "github-copilot";
    case "antigravity":
      return "gemini";
    case "opencode":
      return "openrouter";
  }
}

// src/harness/drivers/opencode.ts
function formatOpenCodeModel(providerId, model) {
  if (model.includes("/")) return model;
  const preset = findProviderPreset(providerId);
  const prefix2 = preset?.opencodePrefix ?? providerId;
  return `${prefix2}/${model}`;
}
var opencodeDriver = {
  id: "opencode",
  binaryName: "opencode",
  installCommand: "npm install -g opencode-ai",
  async runSession(resolved, opts) {
    const preset = findProviderPreset(resolved.provider);
    const envVar = preset?.envVar ?? "OPENAI_API_KEY";
    const allowEnv = { ...opts.extraEnv ?? {} };
    if (resolved.authSecret) allowEnv[envVar] = resolved.authSecret;
    const env = buildCleanSubprocessEnv({
      homeDir: opts.homeDir,
      outDir: opts.outDir,
      allowEnv
    });
    const combinedPrompt = opts.systemPrompt ? `${opts.systemPrompt}

---

${opts.prompt}` : opts.prompt;
    const argPrompt = boundPromptForArgv(combinedPrompt, opts.outDir);
    const providerKey = preset?.opencodePrefix ?? resolved.provider;
    const fileConfig = {
      ...resolved.config.base_url ? {
        provider: {
          [providerKey]: {
            npm: "@ai-sdk/openai-compatible",
            options: { baseURL: resolved.config.base_url, apiKey: `{env:${envVar}}` }
          }
        }
      } : {},
      // The long-prompt file lives outside the workspace, so allow exactly that folder.
      ...argPrompt === combinedPrompt ? {} : { permission: { external_directory: { [`${opts.outDir}/**`]: "allow" } } }
    };
    if (Object.keys(fileConfig).length > 0) {
      const cfgDir = join10(opts.homeDir, ".config", "opencode");
      mkdirSync5(cfgDir, { recursive: true });
      writeFileSync7(join10(cfgDir, "opencode.json"), `${JSON.stringify({ $schema: "https://opencode.ai/config.json", ...fileConfig }, null, 2)}
`, "utf8");
    }
    const modelArg = formatOpenCodeModel(resolved.provider, opts.model);
    const args = [
      "run",
      "--format",
      "json",
      "--model",
      modelArg,
      argPrompt
    ];
    return spawnJsonlHarness({
      bin: "opencode",
      args,
      cwd: opts.workspaceDir,
      env,
      runOpts: opts,
      secrets: [resolved.authSecret, ...opts.forbiddenSecrets ?? []].filter(Boolean)
    });
  },
  async runOneShot(resolved, opts) {
    const scratch = mkdtempSync6(join10(tmpdir6(), "bsf-opencode-oneshot-"));
    try {
      const res = await this.runSession(resolved, {
        role: "chief_of_staff",
        model: opts.model,
        prompt: opts.userPrompt,
        systemPrompt: opts.systemPrompt,
        workspaceDir: opts.cwd ?? scratch,
        homeDir: join10(scratch, "home"),
        outDir: join10(scratch, "out"),
        budgetUsd: 1,
        readOnly: true,
        timeoutMs: opts.timeoutMs ?? 9e4
      });
      if (res.exitCode !== 0 && !res.finalText) {
        throw new Error(`OpenCode one-shot failed (exit ${res.exitCode}): ${res.stderr.slice(0, 300)}`);
      }
      return res.finalText.trim();
    } finally {
      rmSync7(scratch, { recursive: true, force: true });
    }
  }
};

// src/harness/detect.ts
import { execFileSync } from "node:child_process";
import { existsSync as existsSync4 } from "node:fs";
import { homedir } from "node:os";
import { join as join11 } from "node:path";
function hasBinary(bin) {
  try {
    const cmd = process.platform === "win32" ? "where" : "which";
    execFileSync(cmd, [bin], { stdio: "ignore", timeout: 3e3 });
    return true;
  } catch {
    return false;
  }
}
function detectLocalHarnesses(opts = {}) {
  const env = opts.env ?? process.env;
  const home = opts.home ?? homedir();
  const binOk = opts.checkBin ?? hasBinary;
  const results = [];
  const claudeActive = Boolean(env["CLAUDECODE"] || env["CLAUDE_CODE"] || env["CLAUDE_CODE_ENTRYPOINT"] || env["CLAUDE_CODE_SESSION"]);
  const claudeCli = binOk("claude");
  const claudeAuth = Boolean(
    env["CLAUDE_CODE_OAUTH_TOKEN"] || env["ANTHROPIC_API_KEY"] || existsSync4(join11(home, ".claude", ".credentials.json")) || existsSync4(join11(home, ".claude.json"))
  );
  if (claudeActive || claudeCli || claudeAuth) {
    results.push({
      id: "claude-code",
      label: "Claude Code",
      supportedNative: true,
      activeInEnv: claudeActive,
      cliInstalled: claudeCli,
      localAuthFound: claudeAuth,
      detail: claudeActive ? "Active harness in current session" : claudeAuth ? "Installed with local credentials" : "CLI installed"
    });
  }
  const codexActive = Boolean(env["CODEX_SANDBOX"] || env["CODEX_THREAD_ID"] || env["CODEX_CLI"] || env["CODEX_HOME"]);
  const codexCli = binOk("codex");
  const codexHome = env["CODEX_HOME"] ?? join11(home, ".codex");
  const codexAuth = existsSync4(join11(codexHome, "auth.json")) || Boolean(env["OPENAI_API_KEY"]);
  if (codexActive || codexCli || codexAuth) {
    results.push({
      id: "codex",
      label: "OpenAI Codex",
      supportedNative: true,
      activeInEnv: codexActive,
      cliInstalled: codexCli,
      localAuthFound: codexAuth,
      detail: codexActive ? "Active harness in current session" : existsSync4(join11(codexHome, "auth.json")) ? "ChatGPT auth.json found" : "CLI installed"
    });
  }
  const agyActive = Boolean(
    env["ANTIGRAVITY_AGENT"] || env["ANTIGRAVITY_CLI"] || env["AGY_SESSION_ID"] || env["AGY_WORKSPACE"] || env["TERM_PROGRAM"] && /antigravity/i.test(env["TERM_PROGRAM"])
  );
  const agyCli = binOk("agy");
  const agyAuth = existsSync4(join11(home, ".gemini", "antigravity")) || existsSync4(join11(home, ".gemini", "antigravity-cli", "settings.json"));
  if (agyActive || agyCli || agyAuth) {
    results.push({
      id: "antigravity",
      label: "Google Antigravity (agy)",
      supportedNative: true,
      activeInEnv: agyActive,
      cliInstalled: agyCli,
      localAuthFound: agyAuth,
      detail: agyActive ? "Active harness in current session" : agyAuth ? "Local Antigravity profile found" : "CLI installed"
    });
  }
  const copilotActive = Boolean(env["GITHUB_COPILOT"] || env["COPILOT_CLI"] || env["GH_COPILOT"]);
  const copilotCli = binOk("copilot") || binOk("gh");
  const copilotAuth = existsSync4(join11(home, ".config", "github-copilot")) || existsSync4(join11(home, ".config", "gh", "hosts.yml"));
  if (copilotActive || binOk("copilot") || copilotCli && existsSync4(join11(home, ".config", "github-copilot"))) {
    results.push({
      id: "copilot",
      label: "GitHub Copilot",
      supportedNative: true,
      activeInEnv: copilotActive,
      cliInstalled: copilotCli,
      localAuthFound: copilotAuth,
      detail: copilotActive ? "Active harness in current session" : "Zero-secret GitHub Actions auth available"
    });
  }
  const unsupportedChecks = [
    { id: "cursor", label: "Cursor", active: Boolean(env["CURSOR_TRACE_ID"] || env["CURSOR_AGENT"] || env["TERM_PROGRAM"] && /cursor/i.test(env["TERM_PROGRAM"])) },
    { id: "windsurf", label: "Windsurf", active: Boolean(env["WINDSURF_SESSION"] || env["TERM_PROGRAM"] && /windsurf/i.test(env["TERM_PROGRAM"])) },
    { id: "cline", label: "Cline", active: Boolean(env["CLINE_ACTIVE"]) },
    { id: "zed", label: "Zed", active: Boolean(env["ZED_TERM"]) },
    { id: "aider", label: "Aider", active: Boolean(env["AIDER_MODEL"]) }
  ];
  for (const u of unsupportedChecks) {
    if (u.active) {
      results.push({
        id: u.id,
        label: u.label,
        supportedNative: false,
        activeInEnv: true,
        cliInstalled: false,
        localAuthFound: false,
        detail: "IDE/local harness without cloud subscription auth \u2014 use an API key from 16+ providers"
      });
    }
  }
  return results.sort((a, b) => {
    if (a.activeInEnv !== b.activeInEnv) return a.activeInEnv ? -1 : 1;
    if (a.supportedNative !== b.supportedNative) return a.supportedNative ? -1 : 1;
    if (a.localAuthFound !== b.localAuthFound) return a.localAuthFound ? -1 : 1;
    return 0;
  });
}
function primaryDetectedHarness(opts = {}) {
  const all = detectLocalHarnesses(opts);
  return all[0] ?? null;
}

// src/harness/index.ts
var DRIVERS = {
  "claude-code": claudeCodeDriver,
  codex: codexDriver,
  copilot: copilotDriver,
  antigravity: antigravityDriver,
  opencode: opencodeDriver
};
function getHarnessDriver(id) {
  return DRIVERS[id];
}
function billingModeForHarness(config) {
  if (config.driver === "copilot" || config.auth === "github_token") return "credits";
  if (config.auth === "subscription" || config.auth === "self_hosted") return "subscription";
  return "api";
}
function driverLabel(driver, provider, auth) {
  const preset = findProviderPreset(provider);
  const name = preset?.label.split(" (")[0] ?? driver;
  if (auth === "subscription") return `${name} (subscription)`;
  if (auth === "github_token") return "GitHub Copilot (GITHUB_TOKEN)";
  if (auth === "self_hosted") return `${name} (self-hosted subscription)`;
  return driver === "opencode" ? `${name} via OpenCode` : `${name} (API key)`;
}
function resolveHarness(factoryConfig, env = process.env, overrideSecret) {
  const configured = factoryConfig?.harness ?? {
    driver: "claude-code",
    auth: env["CLAUDE_CODE_OAUTH_TOKEN"] || env["FACTORY_HARNESS_AUTH"]?.startsWith("sk-ant-oat") ? "subscription" : "api_key",
    provider: "anthropic"
  };
  const driver = configured.driver;
  const provider = configured.provider ?? defaultProviderForDriver(driver);
  const preset = findProviderPreset(provider);
  let authSecret = (overrideSecret ?? "").trim();
  if (!authSecret) {
    authSecret = (env["FACTORY_HARNESS_AUTH"] ?? "").trim();
  }
  if (!authSecret) {
    if (driver === "claude-code") {
      authSecret = (env["CLAUDE_CODE_OAUTH_TOKEN"] ?? env["ANTHROPIC_API_KEY"] ?? "").trim();
    } else if (driver === "codex") {
      authSecret = (env["CODEX_AUTH_B64"] ?? env["OPENAI_API_KEY"] ?? "").trim();
    } else if (driver === "copilot") {
      authSecret = (env["GITHUB_TOKEN"] ?? env["GH_TOKEN"] ?? "").trim();
    } else if (driver === "antigravity") {
      authSecret = (env["GEMINI_API_KEY"] ?? "").trim();
    } else if (preset) {
      authSecret = (env[preset.envVar] ?? "").trim();
    }
  }
  const effectiveAuth = driver === "claude-code" && authSecret.startsWith("sk-ant-oat") ? "subscription" : configured.auth;
  const finalConfig = {
    ...configured,
    auth: effectiveAuth,
    provider
  };
  return {
    config: finalConfig,
    driver,
    auth: effectiveAuth,
    provider,
    billingMode: billingModeForHarness(finalConfig),
    authSecret,
    label: driverLabel(driver, provider, effectiveAuth)
  };
}
function hasHarnessAuth(resolved) {
  if (resolved.auth === "self_hosted") return true;
  if (resolved.auth === "github_token") return Boolean(resolved.authSecret || process.env["GITHUB_TOKEN"]);
  return resolved.authSecret.length > 0;
}
function candidateBinDirs() {
  const home = homedir2();
  const dirs = [join12(home, ".local", "bin"), join12(home, ".opencode", "bin")];
  if (process.platform === "win32") {
    const localAppData = process.env["LOCALAPPDATA"];
    if (localAppData) dirs.push(join12(localAppData, "agy", "bin"));
  }
  return dirs.filter((d) => existsSync5(d));
}
function addDirsToPath(dirs) {
  const current = (process.env["PATH"] ?? "").split(delimiter).filter(Boolean);
  const added = [];
  for (const d of dirs) {
    if (!current.includes(d)) {
      current.unshift(d);
      added.push(d);
    }
  }
  if (added.length > 0) {
    process.env["PATH"] = current.join(delimiter);
    const ghPath = process.env["GITHUB_PATH"];
    if (ghPath) {
      try {
        appendFileSync2(ghPath, `${added.join("\n")}
`, "utf8");
      } catch {
      }
    }
  }
}
function isHarnessBinaryInstalled(binaryName) {
  addDirsToPath(candidateBinDirs());
  const whichCmd = process.platform === "win32" ? "where" : "which";
  try {
    execFileSync2(whichCmd, [binaryName], { stdio: "ignore", timeout: 5e3 });
    return true;
  } catch {
    return false;
  }
}
function ensureHarnessCli(factoryConfig) {
  const resolved = resolveHarness(factoryConfig);
  const drv = getHarnessDriver(resolved.driver);
  if (isHarnessBinaryInstalled(drv.binaryName)) {
    return { driver: drv.id, installed: true, message: `${drv.binaryName} CLI is already installed.` };
  }
  const res = spawnSync2(drv.installCommand, { shell: true, stdio: "inherit", timeout: 18e4 });
  if (res.status !== 0) {
    throw new Error(`Failed to install ${drv.binaryName} CLI via \`${drv.installCommand}\` (exit ${res.status ?? 1}).`);
  }
  addDirsToPath(candidateBinDirs());
  if (!isHarnessBinaryInstalled(drv.binaryName)) {
    throw new Error(`Installed ${drv.binaryName} via \`${drv.installCommand}\`, but \`${drv.binaryName}\` is still not on PATH.`);
  }
  const ver = spawnSync2(drv.binaryName, ["--version"], {
    shell: process.platform === "win32",
    encoding: "utf8",
    timeout: 15e3
  });
  if (ver.status !== 0) {
    throw new Error(`Installed ${drv.binaryName}, but \`${drv.binaryName} --version\` failed (exit ${ver.status ?? 1}): ${(ver.stderr || ver.stdout || "").trim().slice(0, 200)}`);
  }
  return { driver: drv.id, installed: true, message: `Installed and verified ${drv.binaryName} CLI (${(ver.stdout || "").trim().split(/\r?\n/)[0] || "ok"}).` };
}
async function runHarnessSession(resolved, opts) {
  const drv = getHarnessDriver(resolved.driver);
  return drv.runSession(resolved, opts);
}
async function runOneShotText(resolved, opts) {
  const drv = getHarnessDriver(resolved.driver);
  return drv.runOneShot(resolved, opts);
}

// src/sandbox/supervisor.ts
import { execFileSync as execFileSync3, spawn as spawn4 } from "node:child_process";
import { existsSync as existsSync6, mkdirSync as mkdirSync6, readFileSync as readFileSync5, writeFileSync as writeFileSync8 } from "node:fs";
import { join as join13, resolve as resolve2 } from "node:path";
var LIVE_KEY_PATTERNS = [
  /\bsk_live_[A-Za-z0-9]{16,}/,
  /\brk_live_[A-Za-z0-9]{16,}/,
  /\bpk_live_[A-Za-z0-9]{16,}/,
  /\bwhsec_[A-Za-z0-9]{24,}/,
  /\bAKIA[0-9A-Z]{16}\b/
];
function detectLiveKey(name, value) {
  for (const pat of LIVE_KEY_PATTERNS) {
    if (pat.test(value)) {
      return `Refusing live production credential in sandbox env ${name}. Provide a test/sandbox key instead.`;
    }
  }
  return null;
}
function loadSandboxRecipe(repoDir) {
  const file = join13(repoDir, ".factory", "sandbox", "sandbox.json");
  if (!existsSync6(file)) throw new Error(`Missing ${file}.`);
  return assertValid("sandbox", JSON.parse(readFileSync5(file, "utf8")));
}
function resolveSandboxEnv(recipe, sandboxSecrets) {
  const env = {};
  const secretValues = [];
  const missingSecrets = [];
  for (const entry of recipe.env) {
    if (entry.secret) {
      const val = sandboxSecrets[entry.secret];
      if (val === void 0 || val === "") {
        missingSecrets.push(entry.secret);
        continue;
      }
      const liveErr = detectLiveKey(entry.name, val);
      if (liveErr) throw new Error(liveErr);
      env[entry.name] = val;
      secretValues.push(val);
    } else if (entry.value !== void 0) {
      const liveErr = detectLiveKey(entry.name, entry.value);
      if (liveErr) throw new Error(liveErr);
      env[entry.name] = entry.value;
    }
  }
  return { env, secretValues, missingSecrets };
}
function parseSandboxSecretsEnv(raw) {
  if (!raw || raw.trim() === "") return {};
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed);
      const out2 = {};
      for (const [k, v] of Object.entries(parsed)) if (typeof v === "string") out2[k] = v;
      return out2;
    } catch {
      throw new Error("The sandbox secrets look like JSON but cannot be read. Save them again as valid JSON, or as NAME=value lines.");
    }
  }
  const out = {};
  for (const line of trimmed.split(/\r?\n/)) {
    const clean = line.trim();
    if (!clean || clean.startsWith("#")) continue;
    const eq = clean.indexOf("=");
    if (eq <= 0) continue;
    out[clean.slice(0, eq).trim()] = clean.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
  }
  return out;
}
async function runShellCommand(command, opts) {
  const started = Date.now();
  const secrets = opts.secrets ?? [];
  return await new Promise((resolveCmd) => {
    const child = spawn4(command, {
      cwd: opts.cwd,
      env: { ...process.env, ...opts.env ?? {} },
      shell: true,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout2 = "";
    let stderr = "";
    let finished = false;
    const finish = (code, extraErr = "") => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      const errText2 = extraErr ? `${stderr}
${extraErr}` : stderr;
      resolveCmd({ code, stdout: redactValues(stdout2, secrets), stderr: redactValues(errText2, secrets), durationMs: Date.now() - started });
    };
    const timer = opts.timeoutMs ? setTimeout(() => {
      try {
        if (process.platform === "win32" && child.pid) {
          execFileSync3("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
        } else if (child.pid) {
          process.kill(-child.pid, "SIGTERM");
          setTimeout(() => {
            try {
              if (child.pid) process.kill(-child.pid, "SIGKILL");
            } catch {
            }
          }, 3e3).unref();
        } else {
          child.kill("SIGTERM");
        }
      } catch {
        try {
          child.kill("SIGKILL");
        } catch {
        }
      }
    }, opts.timeoutMs) : void 0;
    child.stdout.on("data", (d) => {
      stdout2 += d.toString("utf8");
    });
    child.stderr.on("data", (d) => {
      stderr += d.toString("utf8");
    });
    child.on("close", (code) => finish(code ?? 1));
    child.on("error", (err) => finish(1, err.message));
  });
}
async function waitForReady(readyCommand, opts) {
  const deadline = Date.now() + opts.timeoutSec * 1e3;
  let lastErr = "";
  while (Date.now() < deadline) {
    if (opts.proc && opts.proc.exitCode !== null) {
      const tail2 = (opts.getLogs?.() ?? "").slice(-600).trim();
      throw new Error(`Daemon exited early with code ${opts.proc.exitCode} before ready (${readyCommand})${tail2 ? `:
${tail2}` : ""}`);
    }
    const res = await runShellCommand(readyCommand, { cwd: opts.cwd, env: opts.env, secrets: opts.secrets, timeoutMs: 15e3 });
    if (res.code === 0) return;
    lastErr = (res.stderr || res.stdout).trim().slice(0, 300);
    await new Promise((r) => setTimeout(r, 1e3));
  }
  const tail = (opts.getLogs?.() ?? "").slice(-600).trim();
  throw new Error(`Ready check timed out after ${opts.timeoutSec}s (${readyCommand}): ${lastErr}${tail ? `
${tail}` : ""}`);
}
var SandboxSupervisor = class {
  constructor(repoDir, recipe, sandboxSecrets = {}, networkName) {
    this.repoDir = repoDir;
    this.recipe = recipe;
    const resolved = resolveSandboxEnv(recipe, sandboxSecrets);
    this.missingSecrets = resolved.missingSecrets;
    if (resolved.missingSecrets.length > 0) {
      process.stderr.write(`Note: optional sandbox secrets not set in FACTORY_SANDBOX_ENV (skipped): ${resolved.missingSecrets.join(", ")}
`);
    }
    this.env = resolved.env;
    this.secretValues = resolved.secretValues;
    if (networkName && process.platform === "linux") {
      try {
        execFileSync3("docker", ["network", "create", networkName], { stdio: "ignore" });
        this.dockerNetwork = networkName;
      } catch {
      }
    }
  }
  repoDir;
  dockerContainers = [];
  dockerNetwork = null;
  daemonProcs = /* @__PURE__ */ new Map();
  daemonLogs = /* @__PURE__ */ new Map();
  edits = [];
  env;
  secretValues;
  missingSecrets;
  recipe;
  get currentRecipe() {
    return this.recipe;
  }
  get secrets() {
    return this.secretValues;
  }
  get sandboxEnv() {
    return this.env;
  }
  get recordedEdits() {
    return this.edits;
  }
  async runSetup() {
    for (const cmd of this.recipe.setup) {
      let last = null;
      for (const waitSec of [0, 10, 30, 60]) {
        if (waitSec > 0) await new Promise((r) => setTimeout(r, waitSec * 1e3));
        last = await runShellCommand(cmd, { cwd: this.repoDir, env: this.env, secrets: this.secretValues, timeoutMs: 9e5 });
        if (last.code === 0) break;
      }
      if (!last || last.code !== 0) throw new Error(`Sandbox setup failed (${cmd}):
${last?.stderr || last?.stdout || "unknown"}`);
    }
  }
  async startServices() {
    for (const svc of this.recipe.services) await this.startOneService(svc);
  }
  async startOneService(svc) {
    const mergedEnv = { ...this.env, ...svc.env ?? {} };
    if (svc.image) {
      const cname = `bsf-svc-${svc.name}-${Date.now().toString(36)}`;
      const args = ["run", "-d", "--rm", "--name", cname];
      if (this.dockerNetwork) args.push("--network", this.dockerNetwork, "--network-alias", svc.name);
      else if (svc.port) args.push("-p", `127.0.0.1:${svc.port}:${svc.port}`);
      for (const [k, v] of Object.entries(svc.env ?? {})) {
        args.push("-e", `${k}=${v.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (whole, name) => this.env[name] ?? whole)}`);
      }
      args.push(svc.image);
      execFileSync3("docker", args, { stdio: "ignore" });
      this.dockerContainers.push(cname);
    } else if (svc.command) {
      this.spawnBackground(`service:${svc.name}`, svc.command, this.repoDir, mergedEnv);
    }
    await waitForReady(svc.ready, { cwd: this.repoDir, env: mergedEnv, secrets: this.secretValues, timeoutSec: svc.timeout_sec ?? 60 });
  }
  async startDaemons(workDir = this.repoDir) {
    if (this.recipe.seed) {
      const seedRes = await runShellCommand(this.recipe.seed, { cwd: workDir, env: this.env, secrets: this.secretValues, timeoutMs: 3e5 });
      if (seedRes.code !== 0) throw new Error(`Sandbox seed failed (${this.recipe.seed}): ${seedRes.stderr || seedRes.stdout}`);
    }
    for (const d of this.recipe.daemons) await this.startOneDaemon(d, workDir);
  }
  async startOneDaemon(d, workDir) {
    const cwd = d.cwd ? resolve2(workDir, d.cwd) : workDir;
    const mergedEnv = { ...this.env, ...d.env ?? {} };
    this.spawnBackground(d.name, d.start, cwd, mergedEnv);
    const proc = this.daemonProcs.get(d.name);
    await waitForReady(d.ready, {
      cwd,
      env: mergedEnv,
      secrets: this.secretValues,
      timeoutSec: d.timeout_sec ?? 90,
      ...proc ? { proc } : {},
      getLogs: () => this.logsOf(d.name)
    });
  }
  spawnBackground(name, command, cwd, env) {
    const proc = spawn4(command, {
      cwd,
      env: { ...process.env, ...env },
      shell: true,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"]
    });
    proc.unref();
    const buf = [];
    this.daemonLogs.set(name, buf);
    const push = (chunk) => {
      buf.push(redactValues(chunk.toString("utf8"), this.secretValues));
      if (buf.length > 500) buf.shift();
    };
    proc.stdout.on("data", push);
    proc.stderr.on("data", push);
    this.daemonProcs.set(name, proc);
  }
  killTree(proc) {
    try {
      proc.stdout?.destroy();
    } catch {
    }
    try {
      proc.stderr?.destroy();
    } catch {
    }
    if (!proc.pid) return;
    if (process.platform === "win32") {
      try {
        execFileSync3("taskkill", ["/PID", String(proc.pid), "/T", "/F"], { stdio: "ignore" });
      } catch {
        try {
          proc.kill("SIGKILL");
        } catch {
        }
      }
    } else {
      try {
        process.kill(-proc.pid, "SIGTERM");
      } catch {
      }
      try {
        process.kill(-proc.pid, "SIGKILL");
      } catch {
      }
      try {
        proc.kill("SIGKILL");
      } catch {
      }
    }
  }
  async stopDaemons() {
    for (const [name, proc] of this.daemonProcs.entries()) {
      if (name.startsWith("service:")) continue;
      this.killTree(proc);
      this.daemonProcs.delete(name);
    }
  }
  async stopAll() {
    for (const proc of this.daemonProcs.values()) this.killTree(proc);
    this.daemonProcs.clear();
    for (const cname of this.dockerContainers) {
      try {
        execFileSync3("docker", ["rm", "-f", cname], { stdio: "ignore" });
      } catch {
      }
    }
    this.dockerContainers.length = 0;
    if (this.dockerNetwork) {
      try {
        execFileSync3("docker", ["network", "rm", this.dockerNetwork], { stdio: "ignore" });
      } catch {
      }
    }
  }
  logsOf(name) {
    return (this.daemonLogs.get(name) ?? []).join("");
  }
  async runChecks(workDir = this.repoDir) {
    const results = [];
    let allOk = true;
    for (const check of this.recipe.checks) {
      const cwd = check.cwd ? resolve2(workDir, check.cwd) : workDir;
      const timeoutMs = (check.timeout_sec ?? 600) * 1e3;
      let res = await runShellCommand(check.command, { cwd, env: this.env, secrets: this.secretValues, timeoutMs });
      let flaky = false;
      if (res.code !== 0) {
        const retry = await runShellCommand(check.command, { cwd, env: this.env, secrets: this.secretValues, timeoutMs });
        if (retry.code === 0) {
          res = retry;
          flaky = true;
        }
      }
      if (res.code !== 0) allOk = false;
      results.push({ check, result: res, flaky });
    }
    return { ok: allOk, results };
  }
  applyEdit(label, why, changes) {
    for (const [k, v] of Object.entries(changes)) {
      const liveErr = detectLiveKey(k, v);
      if (liveErr) throw new Error(liveErr);
      this.env[k] = v;
    }
    this.edits.push({ label, why, changes, at: (/* @__PURE__ */ new Date()).toISOString() });
    if (label === "sandbox_is_wrong") {
      const nextEnv = [...this.recipe.env];
      for (const [k, v] of Object.entries(changes)) {
        const idx = nextEnv.findIndex((e) => e.name === k);
        if (idx >= 0) nextEnv[idx] = { name: k, value: v, why };
        else nextEnv.push({ name: k, value: v, why });
      }
      this.recipe = { ...this.recipe, env: nextEnv };
    }
  }
  renderEnvCheatSheet(repoDir, outDir) {
    const verifyGuidePath = join13(repoDir, ".factory", "sandbox", "how-to-verify.md");
    const verifyGuide = existsSync6(verifyGuidePath) ? readFileSync5(verifyGuidePath, "utf8").trim() : "Exercise the built artifact directly and capture proof into `/out/media/`.";
    const lines = [
      "# Environment Cheat Sheet",
      "",
      `- **Active services:** ${this.recipe.services.length > 0 ? this.recipe.services.map((s) => `${s.name}${s.port ? ` (port ${s.port})` : ""}`).join(", ") : "none"}`,
      `- **Active daemons:** ${this.recipe.daemons.length > 0 ? this.recipe.daemons.map((d) => `${d.name}${d.port ? ` (port ${d.port})` : ""}`).join(", ") : "none"}`,
      `- **Declared checks:** ${this.recipe.checks.length > 0 ? this.recipe.checks.map((c) => `\`${c.name}\`: \`${c.command}\``).join("; ") : "none"}`,
      `- **Proof output directory:** \`${join13(outDir, "media")}\``,
      `- **Result JSON path:** \`${join13(outDir, "result.json")}\``,
      "",
      "## How to Verify This Repository",
      "",
      verifyGuide,
      ""
    ];
    mkdirSync6(outDir, { recursive: true });
    writeFileSync8(join13(outDir, "env.md"), lines.join("\n"), "utf8");
    return lines.join("\n");
  }
};

// src/guardrails/engine.ts
import { existsSync as existsSync7, mkdirSync as mkdirSync7, readFileSync as readFileSync6, writeFileSync as writeFileSync9 } from "node:fs";
import { dirname as dirname2, join as join14 } from "node:path";

// ../node_modules/balanced-match/dist/esm/index.js
var range = (a, b, str) => {
  let begs, beg, left, right = void 0, result;
  let ai = str.indexOf(a);
  let bi = str.indexOf(b, ai + 1);
  let i = ai;
  if (ai >= 0 && bi > 0) {
    if (a === b) {
      return [ai, bi];
    }
    begs = [];
    left = str.length;
    while (i >= 0 && !result) {
      if (i === ai) {
        begs.push(i);
        ai = str.indexOf(a, i + 1);
      } else if (begs.length === 1) {
        const r = begs.pop();
        if (r !== void 0)
          result = [r, bi];
      } else {
        beg = begs.pop();
        if (beg !== void 0 && beg < left) {
          left = beg;
          right = bi;
        }
        bi = str.indexOf(b, i + 1);
      }
      i = ai < bi && ai >= 0 ? ai : bi;
    }
    if (begs.length && right !== void 0) {
      result = [left, right];
    }
  }
  return result;
};

// ../node_modules/brace-expansion/dist/esm/index.js
var escSlash = "\0SLASH" + Math.random().toFixed(16) + "\0";
var escOpen = "\0OPEN" + Math.random().toFixed(16) + "\0";
var escClose = "\0CLOSE" + Math.random().toFixed(16) + "\0";
var escComma = "\0COMMA" + Math.random().toFixed(16) + "\0";
var escPeriod = "\0PERIOD" + Math.random().toFixed(16) + "\0";
var escSlashPattern = new RegExp(escSlash, "g");
var escOpenPattern = new RegExp(escOpen, "g");
var escClosePattern = new RegExp(escClose, "g");
var escCommaPattern = new RegExp(escComma, "g");
var escPeriodPattern = new RegExp(escPeriod, "g");
var slashPattern = /\\\\/g;
var openPattern = /\\{/g;
var closePattern = /\\}/g;
var commaPattern = /\\,/g;
var periodPattern = /\\\./g;
var EXPANSION_MAX = 1e5;
var EXPANSION_MAX_LENGTH = 4e6;
var EXPANSION_MAX_DEPTH = 1e3;
var EXPANSION_MAX_REWRITES = 1e3;
var EXPANSION_MAX_STEPS = 2e7;
var CALL_STEPS = 16;
function numeric(str) {
  return !isNaN(str) ? parseInt(str, 10) : str.charCodeAt(0);
}
function escapeBraces(str) {
  return str.replace(slashPattern, escSlash).replace(openPattern, escOpen).replace(closePattern, escClose).replace(commaPattern, escComma).replace(periodPattern, escPeriod);
}
function unescapeBraces(str) {
  return str.replace(escSlashPattern, "\\").replace(escOpenPattern, "{").replace(escClosePattern, "}").replace(escCommaPattern, ",").replace(escPeriodPattern, ".");
}
function pushAll(target, items) {
  for (let i = 0; i < items.length; i++) {
    target.push(items[i]);
  }
}
function balancedWithBudget(str, masked, budget) {
  if (budget.remaining < 0) {
    return void 0;
  }
  const r = range("{", "}", masked);
  const unmatched = r !== void 0 && masked.indexOf("{") < r[0];
  budget.remaining -= r && !unmatched ? r[1] + 1 : str.length;
  if (!r || budget.remaining < 0) {
    return void 0;
  }
  return {
    end: r[1],
    pre: str.slice(0, r[0]),
    body: str.slice(r[0] + 1, r[1]),
    post: str.slice(r[1] + 1),
    unmatched
  };
}
function maskUnmatchedOpens(masked, budget) {
  budget.remaining -= masked.length;
  const open = [];
  for (let i = 0; i < masked.length; i++) {
    const c = masked.charCodeAt(i);
    if (c === 123) {
      open.push(i);
    } else if (c === 125 && open.length) {
      open.pop();
    }
  }
  let out = "";
  let last = 0;
  for (let i = 0; i < open.length; i++) {
    const at = open[i];
    out += masked.slice(last, at) + "\0";
    last = at + 1;
  }
  return out + masked.slice(last);
}
function commaSetFollows(str, budget) {
  budget.remaining -= str.length;
  if (budget.remaining < 0) {
    return false;
  }
  let close = false;
  for (let i = str.length - 1; i >= 0; i--) {
    const c = str.charCodeAt(i);
    if (c === 125) {
      close = true;
    } else if (c === 10 || c === 13 || c === 8232 || c === 8233) {
      close = false;
    } else if (c === 44 && close && str.charCodeAt(i + 1) !== 44) {
      return true;
    }
  }
  return false;
}
function parseCommaParts(str, budget) {
  const parts = [];
  let carry = "";
  for (; ; ) {
    const m = balancedWithBudget(str, str, budget);
    if (budget.remaining < 0) {
      return void 0;
    }
    if (!m) {
      const tail = str.split(",");
      tail[0] = carry + tail[0];
      pushAll(parts, tail);
      return parts;
    }
    const { pre, body, post } = m;
    const p = pre.split(",");
    p[0] = carry + p[0];
    p[p.length - 1] += "{" + body + "}";
    if (!post.length) {
      pushAll(parts, p);
      return parts;
    }
    carry = p.pop();
    pushAll(parts, p);
    str = post;
  }
}
function bound(value, fallback) {
  return value === void 0 || isNaN(value) ? fallback : value;
}
function expand(str, options = {}) {
  if (!str) {
    return [];
  }
  const max = bound(options.max, EXPANSION_MAX);
  const maxLength = bound(options.maxLength, EXPANSION_MAX_LENGTH);
  const maxDepth = bound(options.maxDepth, EXPANSION_MAX_DEPTH);
  const maxRewrites = bound(options.maxRewrites, EXPANSION_MAX_REWRITES);
  const maxSteps = bound(options.maxSteps, EXPANSION_MAX_STEPS);
  if (str.slice(0, 2) === "{}") {
    str = "\\{\\}" + str.slice(2);
  }
  return expand_(escapeBraces(str), max, maxLength, maxDepth, 0, maxRewrites, { remaining: maxSteps }, true).map(unescapeBraces);
}
function embrace(str) {
  return "{" + str + "}";
}
function isPadded(el) {
  return /^-?0\d/.test(el);
}
function lte(i, y) {
  return i <= y;
}
function gte(i, y) {
  return i >= y;
}
function combine(acc, pre, values, max, maxLength, dropEmpties, budget) {
  const out = [];
  let length = 0;
  let nonEmpty;
  outer: for (let a = 0; a < acc.length; a++) {
    const prefix2 = acc[a] + pre;
    let vs = values;
    if (dropEmpties && !prefix2) {
      if (!nonEmpty)
        nonEmpty = values.filter((v) => v);
      vs = nonEmpty;
    }
    for (let v = 0; v < vs.length; v++) {
      if (out.length >= max)
        break outer;
      const expansion = prefix2 + vs[v];
      if (length + expansion.length > maxLength)
        break outer;
      out.push(expansion);
      length += expansion.length;
    }
  }
  budget.remaining -= out.length;
  return out;
}
function expandSequence(body, isAlphaSequence, max, maxLength, budget) {
  const n = body.split(/\.\./);
  const N = [];
  if (n[0] === void 0 || n[1] === void 0) {
    return N;
  }
  const x = numeric(n[0]);
  const y = numeric(n[1]);
  const width = Math.max(n[0].length, n[1].length);
  let incr = n.length === 3 && n[2] !== void 0 ? Math.max(Math.abs(numeric(n[2])), 1) : 1;
  let test = lte;
  const reverse = y < x;
  if (reverse) {
    incr *= -1;
    test = gte;
  }
  const pad = n.some(isPadded);
  const cost = pad ? width : 1;
  let length = 0;
  for (let i = x; test(i, y) && N.length < max; i += incr) {
    budget.remaining -= cost;
    if (budget.remaining < 0) {
      return void 0;
    }
    let c;
    if (isAlphaSequence) {
      c = String.fromCharCode(i);
      if (c === "\\") {
        c = "";
      }
    } else {
      c = String(i);
      if (pad) {
        const need = width - c.length;
        if (need > 0) {
          const z = new Array(need + 1).join("0");
          if (i < 0) {
            c = "-" + z + c.slice(1);
          } else {
            c = z + c;
          }
        }
      }
    }
    if (length + c.length > maxLength)
      break;
    N.push(c);
    length += c.length;
  }
  return N;
}
function expand_(str, max, maxLength, maxDepth, depth, maxRewrites, budget, isTop) {
  budget.remaining -= CALL_STEPS;
  if (depth > maxDepth) {
    return [str];
  }
  let acc = [""];
  let rewrites = 0;
  let dropEmpties = false;
  let firstGroup = true;
  let masked = str;
  for (; ; ) {
    const m = balancedWithBudget(str, masked, budget);
    if (!m) {
      return combine(acc, str, [""], max, maxLength, dropEmpties, budget);
    }
    if (m.unmatched) {
      masked = maskUnmatchedOpens(masked, budget);
    }
    const pre = m.pre;
    const literal2 = () => combine(acc, pre + "{" + m.body + "}" + m.post, [""], max, maxLength, dropEmpties, budget);
    if (/\$$/.test(pre)) {
      acc = combine(acc, pre + "{" + m.body + "}", [""], max, maxLength, dropEmpties && !m.post.length, budget);
      firstGroup = false;
      if (!m.post.length)
        break;
      str = m.post;
      masked = masked.slice(m.end + 1);
      continue;
    }
    const isNumericSequence = /^-?\d+\.\.-?\d+(?:\.\.-?\d+)?$/.test(m.body);
    const isAlphaSequence = /^[a-zA-Z]\.\.[a-zA-Z](?:\.\.-?\d+)?$/.test(m.body);
    const isSequence = isNumericSequence || isAlphaSequence;
    const isOptions = m.body.indexOf(",") >= 0;
    if (!isSequence && !isOptions) {
      if (rewrites < maxRewrites && commaSetFollows(m.post, budget)) {
        rewrites++;
        str = m.pre + "{" + m.body + escClose + m.post;
        masked = masked.slice(0, m.end) + escClose + masked.slice(m.end + 1);
        isTop = true;
        continue;
      }
      return literal2();
    }
    if (firstGroup) {
      dropEmpties = isTop && !isSequence;
      firstGroup = false;
    }
    let values;
    if (isSequence) {
      values = expandSequence(m.body, isAlphaSequence, max, maxLength, budget);
      if (!values) {
        return literal2();
      }
    } else {
      let n = parseCommaParts(m.body, budget);
      if (!n) {
        return literal2();
      }
      if (n.length === 1 && n[0] !== void 0) {
        n = expand_(n[0], max, maxLength, maxDepth, depth + 1, maxRewrites, budget, false).map(embrace);
        if (budget.remaining < 0) {
          return literal2();
        }
        if (n.length === 1) {
          const next2 = combine(acc, pre + n[0], [""], max, maxLength, dropEmpties && !m.post.length, budget);
          if (budget.remaining < 0) {
            return literal2();
          }
          acc = next2;
          if (!m.post.length)
            break;
          str = m.post;
          masked = masked.slice(m.end + 1);
          continue;
        }
      }
      let dropsEmpties = dropEmpties && !m.post.length && !pre;
      for (let d = 0; dropsEmpties && d < acc.length; d++) {
        if (acc[d]) {
          dropsEmpties = false;
        }
      }
      values = [];
      let valuesLength = 0;
      outer: for (let j = 0; j < n.length; j++) {
        const expanded = expand_(n[j], max, maxLength, maxDepth, depth + 1, maxRewrites, budget, false);
        if (budget.remaining < 0) {
          return literal2();
        }
        for (let k = 0; k < expanded.length; k++) {
          const v = expanded[k];
          if (dropsEmpties && !v)
            continue;
          if (values.length >= max || valuesLength + v.length > maxLength) {
            break outer;
          }
          values.push(v);
          valuesLength += v.length;
        }
      }
    }
    const next = combine(acc, pre, values, max, maxLength, dropEmpties && !m.post.length, budget);
    if (budget.remaining < 0) {
      return literal2();
    }
    acc = next;
    if (!m.post.length)
      break;
    str = m.post;
    masked = masked.slice(m.end + 1);
  }
  return acc;
}

// ../node_modules/@isaacs/nonrecursive-glob-match/dist/esm/numeric-range.js
var digit = (a, b) => a === b ? { t: "lit", ch: String(a) } : { t: "class", re: new RegExp(`^[${a}-${b}]$`) };
var prefix = (d, alts) => alts.map((s) => [digit(d, d), ...s]);
var fixed = (a, b) => {
  if (!a)
    return [[]];
  let lo = +a[0];
  let hi = +b[0];
  const ra = a.slice(1);
  const rb = b.slice(1);
  if (lo === hi)
    return prefix(lo, fixed(ra, rb));
  const zeros = "0".repeat(ra.length);
  const nines = "9".repeat(ra.length);
  const out = [];
  if (ra !== zeros)
    out.push(...prefix(lo++, fixed(ra, nines)));
  const last = rb === nines ? [] : prefix(hi--, fixed(zeros, rb));
  if (lo <= hi) {
    out.push([digit(lo, hi), ...Array.from(ra, () => digit(0, 9))]);
  }
  out.push(...last);
  return out;
};
var nonneg = (a, b, width) => {
  if (width) {
    return fixed(String(a).padStart(width, "0"), String(b).padStart(width, "0"));
  }
  const out = [];
  for (let len = String(a).length; len <= String(b).length; len++) {
    const lo = Math.max(a, len === 1 ? 0 : 10 ** (len - 1));
    const hi = Math.min(b, 10 ** len - 1);
    out.push(...fixed(String(lo), String(hi)));
  }
  return out;
};
var numericRange = (loStr, hiStr) => {
  let lo = Number(loStr);
  let hi = Number(hiStr);
  if (!Number.isSafeInteger(lo) || !Number.isSafeInteger(hi))
    return;
  if (lo > hi)
    [lo, hi] = [hi, lo];
  const padded = /^-?0\d/.test(loStr) || /^-?0\d/.test(hiStr);
  const width = padded ? Math.max(loStr.length, hiStr.length) : 0;
  const out = [];
  if (lo < 0) {
    const neg = nonneg(Math.max(-hi, 1), -lo, width && width - 1);
    out.push(...neg.map((s) => [{ t: "lit", ch: "-" }, ...s]));
  }
  if (hi >= 0)
    out.push(...nonneg(Math.max(lo, 0), hi, width));
  return out;
};

// ../node_modules/@isaacs/nonrecursive-glob-match/dist/esm/parse-class.js
var posixClasses = {
  "[:alnum:]": ["\\p{L}\\p{Nl}\\p{Nd}"],
  "[:alpha:]": ["\\p{L}\\p{Nl}"],
  "[:ascii:]": ["\\x00-\\x7f"],
  "[:blank:]": ["\\p{Zs}\\t"],
  "[:cntrl:]": ["\\p{Cc}"],
  "[:digit:]": ["\\p{Nd}"],
  "[:graph:]": ["\\p{Z}\\p{C}", true],
  "[:lower:]": ["\\p{Ll}"],
  "[:print:]": ["\\p{C}", true],
  "[:punct:]": ["\\p{P}\\p{S}"],
  "[:space:]": ["\\p{Z}\\t\\r\\n\\v\\f"],
  "[:upper:]": ["\\p{Lu}"],
  "[:word:]": ["\\p{L}\\p{Nl}\\p{Nd}\\p{Pc}"],
  "[:xdigit:]": ["A-Fa-f0-9"]
};
var braceEscape = (s) => s.replace(/[[\]\\-]/g, "\\$&");
var noMatch = /$./;
var parseClass = (glob, position, nocase = false, form) => {
  const norm = (c) => {
    const n = form ? c.normalize(form) : c;
    return [...n].length === 1 ? n : c;
  };
  const pos = position;
  if (glob.charAt(pos) !== "[") {
    throw new Error("not in a brace expression");
  }
  const ranges = [];
  const negs = [];
  let i = pos + 1;
  let sawStart = false;
  let escaping = false;
  let negate = false;
  let endPos = pos;
  let rangeStart = "";
  WHILE: while (i < glob.length) {
    const c = String.fromCodePoint(glob.codePointAt(i));
    if ((c === "!" || c === "^") && i === pos + 1) {
      negate = true;
      i++;
      continue;
    }
    if (c === "]" && sawStart && !escaping) {
      endPos = i + 1;
      break;
    }
    sawStart = true;
    if (c === "\\") {
      if (!escaping) {
        escaping = true;
        i++;
        continue;
      }
    }
    if (c === "[" && !escaping) {
      for (const [cls, [unip, neg]] of Object.entries(posixClasses)) {
        if (glob.startsWith(cls, i)) {
          if (rangeStart) {
            return [noMatch, glob.length - pos];
          }
          i += cls.length;
          if (neg)
            negs.push(unip);
          else
            ranges.push(unip);
          continue WHILE;
        }
      }
    }
    escaping = false;
    const n = norm(c);
    if (rangeStart) {
      if (n.codePointAt(0) > rangeStart.codePointAt(0)) {
        ranges.push(braceEscape(rangeStart) + "-" + braceEscape(n));
      } else if (n === rangeStart) {
        ranges.push(braceEscape(n));
      }
      rangeStart = "";
      i += c.length;
      continue;
    }
    if (glob.startsWith("-]", i + c.length)) {
      ranges.push(braceEscape(n + "-"));
      i += c.length + 1;
      continue;
    }
    if (glob.startsWith("-", i + c.length)) {
      rangeStart = n;
      i += c.length + 1;
      continue;
    }
    ranges.push(braceEscape(n));
    i += c.length;
  }
  if (endPos < i) {
    return [noMatch, 0];
  }
  if (!ranges.length && !negs.length) {
    return [noMatch, glob.length - pos];
  }
  const sranges = "[" + (negate ? "^" : "") + ranges.join("") + "]";
  const snegs = "[" + (negate ? "" : "^") + negs.join("") + "]";
  const comb = "^" + (ranges.length && negs.length ? "(" + sranges + "|" + snegs + ")" : ranges.length ? sranges : snegs);
  return [new RegExp(comb, nocase ? "iu" : "u"), endPos - pos];
};

// ../node_modules/@isaacs/nonrecursive-glob-match/dist/esm/index.js
var MATCH = { t: "match", id: 0 };
var extTypes = "!?+*@";
var lit = (ch) => ({ t: "lit", ch });
var reEscape = (s) => s.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
var newFoldRe = (s) => new RegExp(`^${reEscape(s)}$`, "iu");
var foldCache = /* @__PURE__ */ new Map();
var foldRe = (ch) => {
  let re = foldCache.get(ch);
  if (!re) {
    re = newFoldRe(ch);
    if (foldCache.size >= 1e3)
      foldCache.clear();
    foldCache.set(ch, re);
  }
  return re;
};
var litMatch = (l, c) => {
  if (c === l.ch)
    return true;
  if (!l.re)
    return false;
  const code = c.charCodeAt(0);
  if (code >= 128)
    return l.re.test(c);
  const ascii = l.ascii ??= new Uint8Array(128);
  ascii[code] ||= l.re.test(c) ? 1 : 2;
  return ascii[code] === 1;
};
var tokenize = (p, nocase, noext, form, mark) => {
  const toks = [];
  for (let i = 0; i < p.length; ) {
    const c = String.fromCodePoint(p.codePointAt(i));
    if (mark) {
      const m = c === "\\" && p.startsWith(mark, i + 1) ? 1 : 0;
      if (m || c === mark) {
        const start = i + m + mark.length;
        const end = p.indexOf(mark, start);
        const r = /^(-?\d+)\.\.(-?\d+)$/.exec(p.slice(start, end));
        const alts = end !== -1 && r && numericRange(r[1], r[2]);
        if (alts) {
          toks.push({ t: "ext", type: "@", alts });
          i = end + mark.length;
          continue;
        }
      }
    }
    if (c === "\\") {
      const e = p.codePointAt(i + 1);
      const ch = e === void 0 ? c : String.fromCodePoint(e);
      toks.push(lit(ch));
      i += 1 + ch.length;
      continue;
    }
    if (c === "[") {
      const [re, consumed] = parseClass(p, i, nocase, form);
      if (consumed) {
        toks.push({ t: "class", re });
        i += consumed;
        continue;
      }
    }
    if (!noext && extTypes.includes(c) && p[i + 1] === "(") {
      toks.push({ t: "open", type: c });
      i += 2;
      continue;
    }
    toks.push(!noext && c === "|" ? { t: "bar" } : !noext && c === ")" ? { t: "close" } : c === "*" ? { t: "star" } : c === "?" ? { t: "any" } : lit(c));
    i += c.length;
  }
  return toks;
};
var pair = (toks) => {
  const pairs = /* @__PURE__ */ new Map();
  const stack = [];
  toks.forEach((tok, i) => {
    if (tok.t === "open")
      stack.push(i);
    else if (tok.t === "close" && stack.length)
      pairs.set(stack.pop(), i);
  });
  return pairs;
};
var build = (toks, pairs, start, end, top) => {
  let seq = [];
  const alts = [seq];
  for (let i = start; i < end; i++) {
    const tok = toks[i];
    const close = pairs.get(i);
    if (tok.t === "open" && close !== void 0) {
      const sub = build(toks, pairs, i + 1, close, false);
      seq.push({ t: "ext", type: tok.type, alts: sub });
      i = close;
    } else if (tok.t === "bar" && !top) {
      alts.push(seq = []);
    } else if (tok.t === "open") {
      seq.push(lit(tok.type), lit("("));
    } else if (tok.t === "bar") {
      seq.push(lit("|"));
    } else if (tok.t === "close") {
      seq.push(lit(")"));
    } else {
      seq.push(tok);
    }
  }
  return alts;
};
var normalize = (items, form) => {
  const out = [];
  let run2 = "";
  const flush = () => {
    for (const ch of run2.normalize(form))
      out.push(lit(ch));
    run2 = "";
  };
  for (const it of items) {
    if (it.t === "lit") {
      run2 += it.ch;
      continue;
    }
    flush();
    out.push(it.t === "ext" ? { ...it, alts: it.alts.map((a) => normalize(a, form)) } : it);
  }
  flush();
  return out;
};
var compile = (items, nocase) => {
  let id = 1;
  const split = (out) => ({ t: "split", id: id++, out });
  const seq = (items2, next) => items2.reduceRight((next2, it) => item(it, next2), next);
  const item = (it, next) => {
    switch (it.t) {
      case "lit":
        const re = nocase ? foldRe(it.ch) : void 0;
        return { t: "lit", id: id++, ch: it.ch, re, next };
      case "any":
      case "star":
        return { t: it.t, id: id++, next };
      case "class":
        return { t: "class", id: id++, re: it.re, next };
    }
    const alts = (next2) => it.alts.map((a) => seq(a, next2));
    switch (it.type) {
      case "@":
        return split(alts(next));
      case "?":
        return split([next, ...alts(next)]);
      case "!":
        return { t: "neg", id: id++, sub: split(alts(MATCH)), next };
    }
    const after = split([]);
    const entry = split(alts(after));
    after.out.push(next, entry);
    return it.type === "*" ? after : entry;
  };
  const start = seq(items, MATCH);
  return [start, id];
};
var show = (start) => {
  const lines = [];
  const seen = /* @__PURE__ */ new Set();
  const ref = (n) => n.t === "match" ? "match" : String(n.id);
  const walk = (n, indent) => {
    if (n.t === "match" || seen.has(n))
      return;
    seen.add(n);
    const line = (desc) => lines.push(`${indent}${n.id}: ${desc}`);
    switch (n.t) {
      case "split":
        line(`split -> ${n.out.map(ref).join(", ")}`);
        for (const o of n.out)
          walk(o, indent);
        return;
      case "neg":
        line(`!(${ref(n.sub)}) -> ${ref(n.next)}`);
        walk(n.sub, indent + "  ");
        return walk(n.next, indent);
      case "lit":
        line(`${JSON.stringify(n.ch)} -> ${ref(n.next)}`);
        break;
      case "class":
        line(`${n.re} -> ${ref(n.next)}`);
        break;
      default:
        line(`${n.t === "any" ? "?" : "*"} -> ${ref(n.next)}`);
    }
    walk(n.next, indent);
  };
  walk(start, "");
  return [`start -> ${ref(start)}`, ...lines].join("\n");
};
var State = class {
  // set by the Sim, to mark the nodes that this state has
  gen;
  threads = [];
  match = false;
  runs = [];
  // the sorted ids of the threads, with 0 for a match, once the
  // state is done
  ids = [];
  constructor(gen) {
    this.gen = gen;
  }
  // no threads, so nothing more can match
  get dead() {
    return !this.threads.length && !this.match && !this.runs.length;
  }
};
var sameState = (a, b) => {
  if (a.ids.length !== b.ids.length)
    return false;
  if (a.runs.length !== b.runs.length)
    return false;
  if (a.ids.some((id, i) => id !== b.ids[i]))
    return false;
  return a.runs.every((r) => b.runs.some((o) => o.neg === r.neg && sameState(o.state, r.state)));
};
var marks = (size) => ({
  has: new Float64Array(size),
  seen: new Float64Array(size),
  gen: 0
});
var Sim = class {
  // `.` and `..` only match literal dots, even with `dot:true`
  dots;
  // the string starts with `.`, and `dot:true` is not set
  dotStart;
  #marks;
  constructor(dots, dotStart, marks2) {
    this.dots = dots;
    this.dotStart = dotStart;
    this.#marks = marks2;
  }
  state() {
    return new State(++this.#marks.gen);
  }
  // sort the ids of a state, once it has all of its threads
  done(state) {
    state.ids = state.threads.map((n) => n.id).sort((a, b) => a - b);
    if (state.match)
      state.ids.unshift(MATCH.id);
    return state;
  }
  // true the first time that the state walks through the node, so
  // that loops in the graph stop
  #visit(state, node) {
    const { seen } = this.#marks;
    if (seen[node.id] === state.gen)
      return false;
    seen[node.id] = state.gen;
    return true;
  }
  #addThread(state, node) {
    const { has } = this.#marks;
    if (has[node.id] === state.gen)
      return false;
    has[node.id] = state.gen;
    state.threads.push(node);
    return true;
  }
  // wildcards only match a leading dot if `dot:true`. In a negated
  // sub-pattern, this does not apply, because the negation itself
  // can not match a leading dot.
  restricted(i, top) {
    return top && (this.dots || this.dotStart && i === 0);
  }
  add(state, node, i, top) {
    switch (node.t) {
      case "split":
        if (!this.#visit(state, node))
          return;
        for (const o of node.out)
          this.add(state, o, i, top);
        return;
      case "neg":
        if (!this.#visit(state, node))
          return;
        const sub = this.state();
        this.add(sub, node.sub, i, false);
        this.done(sub);
        return this.addRun(state, { t: "run", neg: node, state: sub }, i, top);
      case "star":
        if (this.restricted(i, top))
          return;
        if (this.#addThread(state, node))
          this.add(state, node.next, i, top);
        return;
      case "match":
        state.match = true;
        return;
      default:
        this.#addThread(state, node);
    }
  }
  addRun(state, run2, i, top) {
    for (const r of state.runs) {
      if (r.neg === run2.neg && sameState(r.state, run2.state))
        return;
    }
    state.runs.push(run2);
    if (!run2.state.match) {
      this.add(state, run2.neg.next, i, top);
    }
  }
  // the threads after char `c`, at index `i`
  step(state, c, i, top) {
    const next = this.state();
    for (const th of state.threads) {
      switch (th.t) {
        case "lit":
          if (litMatch(th, c)) {
            this.add(next, th.next, i + 1, top);
          }
          break;
        case "any":
          if (!this.restricted(i, top))
            this.add(next, th.next, i + 1, top);
          break;
        case "class":
          if (!this.restricted(i, top) && th.re.test(c)) {
            this.add(next, th.next, i + 1, top);
          }
          break;
        case "star":
          if (!this.restricted(i, top))
            this.add(next, th, i + 1, top);
      }
    }
    if (!this.restricted(i, top)) {
      for (const run2 of state.runs) {
        if (run2.state.dead) {
          this.addRun(next, run2, i + 1, top);
          continue;
        }
        const sub = this.step(run2.state, c, i, false);
        this.addRun(next, { t: "run", neg: run2.neg, state: sub }, i + 1, top);
      }
    }
    return this.done(next);
  }
};
var stateKey = (state) => {
  const ids = state.ids.join();
  if (!state.runs.length)
    return ids;
  const runs = state.runs.map((r) => `${r.neg.id}(${stateKey(r.state)})`);
  return `${ids}|${runs.sort().join("|")}`;
};
var DFA_BUDGET = 1 << 18;
var Dfa = class {
  #start;
  #states = /* @__PURE__ */ new Map();
  #size = 0;
  #plain;
  #dotStart;
  #sim;
  #dotSim;
  constructor(start, marks2) {
    this.#start = start;
    this.#sim = new Sim(false, false, marks2);
    this.#dotSim = new Sim(false, true, marks2);
  }
  #make(state) {
    return {
      state,
      match: state.match,
      dead: state.dead,
      next: /* @__PURE__ */ new Map()
    };
  }
  #intern(state) {
    const key = stateKey(state);
    const found = this.#states.get(key);
    if (found)
      return found;
    if (this.#size > DFA_BUDGET)
      this.#clear();
    const d = this.#make(state);
    this.#states.set(key, d);
    this.#size += key.length + 1;
    return d;
  }
  #clear() {
    this.#states.clear();
    this.#size = 0;
    this.#plain = void 0;
    this.#dotStart = void 0;
  }
  start(dotStart) {
    if (dotStart) {
      if (this.#dotStart)
        return this.#dotStart;
      const state2 = this.#dotSim.state();
      this.#dotSim.add(state2, this.#start, 0, true);
      return this.#dotStart = this.#make(this.#dotSim.done(state2));
    }
    if (this.#plain)
      return this.#plain;
    const state = this.#sim.state();
    this.#sim.add(state, this.#start, 0, true);
    return this.#plain = this.#intern(this.#sim.done(state));
  }
  // the next state, after a miss in `d.ascii`
  next(d, c) {
    const code = c.charCodeAt(0);
    const found = code < 128 ? void 0 : d.next.get(c);
    if (found)
      return found;
    const n = d === this.#dotStart ? this.#intern(this.#dotSim.step(d.state, c, 0, true)) : this.#intern(this.#sim.step(d.state, c, 1, true));
    if (code < 128) {
      if (!d.ascii) {
        d.ascii = new Array(128);
        this.#size += 128;
      }
      d.ascii[code] = n;
    } else {
      d.next.set(c, n);
    }
    this.#size++;
    return n;
  }
};
var linear = (start) => {
  const nodes = [];
  for (let n = start; n.t !== "match"; n = n.next) {
    if (n.t === "split" || n.t === "neg")
      return void 0;
    nodes.push(n);
  }
  return nodes;
};
var testLinear = (nodes, chars, start, end) => {
  let ni = 0;
  let ci = start;
  let starNi = -1;
  let starCi = 0;
  while (ci < end) {
    const n = nodes[ni];
    if (n?.t === "star") {
      starNi = ni++;
      starCi = ci;
      continue;
    }
    const c = chars[ci];
    if (n && (n.t === "any" || n.t === "lit" && litMatch(n, c) || n.t === "class" && n.re.test(c))) {
      ni++;
      ci++;
      continue;
    }
    if (starNi === -1)
      return false;
    ni = starNi + 1;
    ci = ++starCi;
  }
  while (nodes[ni]?.t === "star")
    ni++;
  return ni === nodes.length;
};
var lengths = (items) => {
  let min = 0;
  let max = 0;
  for (const it of items) {
    const [lo, hi] = itemLengths(it);
    min += lo;
    max += hi;
  }
  return [min, max];
};
var itemLengths = (it) => {
  if (it.t === "star")
    return [0, Infinity];
  if (it.t !== "ext")
    return [1, 1];
  if (it.type === "!")
    return [0, Infinity];
  const alts = it.alts.map(lengths);
  const min = Math.min(...alts.map((a) => a[0]));
  const max = Math.max(...alts.map((a) => a[1]));
  const loop = max === 0 ? 0 : Infinity;
  return it.type === "@" ? [min, max] : it.type === "?" ? [0, max] : it.type === "*" ? [0, loop] : [min, loop];
};
var hasAffix = (lits, chars, start) => {
  for (let j = 0; j < lits.length; j++) {
    if (!litMatch(lits[j], chars[start + j]))
      return false;
  }
  return true;
};
var slashOrSurrogate = /[/\ud800-\udfff]/;
var surrogate = /[\ud800-\udfff]/;
var codePoints = (s) => surrogate.test(s) ? [...s] : s;
var noSlash = (s) => {
  if (s.includes("/")) {
    throw new Error("can only match a single path portion, got: " + s);
  }
};
var Matcher = class {
  pattern;
  options;
  #start;
  // the number of node ids
  #size;
  #marks;
  // the Sim for strings that are only `.` or `..`
  #dotsSim;
  // the string to compare, if the pattern has no magic. With
  // `nocase:true`, the RegExp that folds case is made when it is
  // first used.
  #literal;
  #literalFold = false;
  #literalRe;
  // the nodes between the prefix and suffix, if the graph is a
  // single chain
  #linear;
  // the linear nodes are only `*` and `?`, so the length bounds and
  // the prefix and suffix decide the match
  #wild = false;
  // the least and most chars that a match can have
  #min = 0;
  #max = Infinity;
  // the literals that a match must start and end with. Each one
  // matches exactly one char, and they are distinct items in the
  // pattern, so a string that does not have them can not match.
  #prefix = [];
  #suffix = [];
  // the prefix and suffix as strings, if they do not fold case
  #prefixStr;
  #suffixStr;
  // there is a prefix or suffix to check
  #affix = false;
  #dfa;
  #form;
  constructor(pattern, options = {}) {
    if (pattern.includes("/")) {
      throw new Error("can only match a single path portion, got pattern: " + pattern);
    }
    this.pattern = pattern;
    this.options = options;
    const { nocase = false, noext = false, normalize: n } = options;
    this.#form = n === true ? "NFC" : n || void 0;
    const literal2 = /^[?*+@]\(\)$/.test(pattern);
    const toks = tokenize(pattern, nocase, noext || literal2, this.#form, options.rangeMark);
    let [items] = build(toks, pair(toks), 0, toks.length, true);
    if (this.#form)
      items = normalize(items, this.#form);
    const [start, size] = compile(items, nocase);
    this.#start = start;
    this.#size = size;
    if (items.every((it) => it.t === "lit")) {
      this.#literal = items.map((it) => it.ch).join("");
      this.#literalFold = nocase;
    } else {
      const lit2 = (it) => it.t !== "lit" ? void 0 : nocase ? { ch: it.ch, re: foldRe(it.ch) } : { ch: it.ch };
      for (const it of items) {
        const l = lit2(it);
        if (!l)
          break;
        this.#prefix.push(l);
      }
      for (let j = items.length - 1; j >= 0; j--) {
        const l = lit2(items[j]);
        if (!l)
          break;
        this.#suffix.unshift(l);
      }
      this.#affix = !!(this.#prefix.length || this.#suffix.length);
      if (!nocase) {
        this.#prefixStr = this.#prefix.map((l) => l.ch).join("");
        this.#suffixStr = this.#suffix.map((l) => l.ch).join("");
      }
      this.#linear = linear(this.#start)?.slice(this.#prefix.length, -this.#suffix.length || void 0);
      this.#wild = !!this.#linear?.every((n2) => n2.t === "star" || n2.t === "any");
      const [min, max] = lengths(items);
      this.#min = min;
      this.#max = max;
    }
  }
  test(s) {
    if (this.#form) {
      noSlash(s);
      return this.#test(s.normalize(this.#form));
    }
    if (slashOrSurrogate.test(s)) {
      noSlash(s);
      return this.#test(s, [...s]);
    }
    return this.#test(s, s);
  }
  /**
   * The same as {@link Matcher#test}, but the string is not checked
   * for `/` chars, so the result for a string that has one is not
   * defined. Only use it for a string that is known to be one path
   * portion, such as a part of a path that was split on `/`. It can
   * be faster, because some patterns do not need to look at each char
   * of the string.
   */
  testUnchecked(s) {
    return this.#test(this.#form ? s.normalize(this.#form) : s);
  }
  // Test a string that has no `/`. `chars` indexes it by code point.
  // If it is not given, it is only found if a step needs it.
  #test(s, chars) {
    if (this.#literal !== void 0) {
      return this.#literalFold ? (this.#literalRe ??= newFoldRe(this.#literal)).test(s) : s === this.#literal;
    }
    const min = this.#min;
    const max = this.#max;
    if (chars === void 0) {
      const most = s.length;
      const least = most + 1 >> 1;
      if (most < min || least > max)
        return false;
      if (least < min || most > max)
        chars = codePoints(s);
    }
    if (chars !== void 0 && (chars.length < min || chars.length > max)) {
      return false;
    }
    const prefix2 = this.#prefix.length;
    if (this.#affix) {
      if (this.#prefixStr !== void 0 && this.#suffixStr !== void 0) {
        if (!s.startsWith(this.#prefixStr) || !s.endsWith(this.#suffixStr)) {
          return false;
        }
      } else {
        chars ??= codePoints(s);
        const end = chars.length - this.#suffix.length;
        if (!hasAffix(this.#prefix, chars, 0) || !hasAffix(this.#suffix, chars, end)) {
          return false;
        }
      }
    }
    const dotStart = !this.options.dot && s.startsWith(".");
    if (this.#linear) {
      if (s === "." || s === "..")
        return false;
      if (dotStart && !prefix2)
        return false;
      if (this.#wild)
        return true;
      chars ??= codePoints(s);
      const end = chars.length - this.#suffix.length;
      return testLinear(this.#linear, chars, prefix2, end);
    }
    chars ??= codePoints(s);
    if (s === "." || s === "..") {
      this.#marks ??= marks(this.#size);
      const sim = this.#dotsSim ??= new Sim(true, false, this.#marks);
      const start = sim.state();
      sim.add(start, this.#start, 0, true);
      let state = sim.done(start);
      for (let i = 0; i < chars.length; i++) {
        state = sim.step(state, chars[i], i, true);
      }
      return state.match;
    }
    this.#marks ??= marks(this.#size);
    const dfa = this.#dfa ??= new Dfa(this.#start, this.#marks);
    let d = dfa.start(dotStart);
    const str = chars === s;
    for (let i = 0; i < chars.length; i++) {
      if (d.dead)
        return false;
      const code = str ? s.charCodeAt(i) : chars[i].charCodeAt(0);
      d = d.ascii?.[code] ?? dfa.next(d, chars[i]);
    }
    return d.match;
  }
  /** a readable listing of the state machine */
  toString() {
    return show(this.#start);
  }
};

// ../node_modules/minimatch/dist/esm/assert-valid-pattern.js
var MAX_PATTERN_LENGTH = 1024 * 64;
var assertValidPattern = (pattern) => {
  if (typeof pattern !== "string") {
    throw new TypeError("invalid pattern");
  }
  if (pattern.length > MAX_PATTERN_LENGTH) {
    throw new TypeError("pattern is too long");
  }
};

// ../node_modules/minimatch/dist/esm/escape.js
var escape2 = (s, { windowsPathsNoEscape = false, magicalBraces = false } = {}) => {
  const e = magicalBraces ? windowsPathsNoEscape ? s.replace(/[?*()[\]{}]/g, "[$&]") : s.replace(/[?*()[\]\\{}]/g, "\\$&") : windowsPathsNoEscape ? s.replace(/[?*()[\]]/g, "[$&]") : s.replace(/[?*()[\]\\]/g, "\\$&");
  const c = e.charAt(0);
  if (c === "#") {
    return (windowsPathsNoEscape ? "[#]" : "\\#") + e.slice(1);
  }
  if (c === "!") {
    return (windowsPathsNoEscape ? "@(!)" : "\\!") + e.slice(1);
  }
  return e;
};

// ../node_modules/minimatch/dist/esm/unescape.js
var unescape = (s, { windowsPathsNoEscape = false, magicalBraces = true } = {}) => {
  if (windowsPathsNoEscape && s.startsWith("@(!)")) {
    return "!" + unescape(s.slice(4), { windowsPathsNoEscape, magicalBraces });
  }
  if (magicalBraces) {
    return windowsPathsNoEscape ? s.replace(/\[([^/\\])\]/g, "$1") : s.replace(/((?!\\).|^)\[([^/\\])\]/g, "$1$2").replace(/\\([^/])/g, "$1");
  }
  return windowsPathsNoEscape ? s.replace(/\[([^/\\{}])\]/g, "$1") : s.replace(/((?!\\).|^)\[([^/\\{}])\]/g, "$1$2").replace(/\\([^/{}])/g, "$1");
};

// ../node_modules/minimatch/dist/esm/index.js
var DEFAULT_BRACE_EXPAND_MAX = 1e5;
var DEFAULT_GLOB_STAR_RECURSION_MAX = 200;
var AWE_KEY = "allowWindowsEscape";
var minimatch = (p, pattern, options) => {
  assertValidPattern(pattern);
  if (!options?.nocomment && pattern.charAt(0) === "#") {
    return false;
  }
  return cachedMinimatch(pattern, options).match(p);
};
var cache = /* @__PURE__ */ new Map();
var oldCache = /* @__PURE__ */ new Map();
var cacheSize = 0;
var cacheTotalWeight = 0;
var cacheMax = 256;
var cacheMaxWeight = 1 << 15;
var cacheMaxEntryWeight = 1 << 12;
var cacheWeight = (mm) => {
  let w = mm.pattern.length;
  for (const s of mm.globSet) {
    w += s.length + 1;
    if (w > cacheMaxEntryWeight)
      break;
  }
  return w;
};
var tri = (v) => v === void 0 ? 0 : v ? 2 : 1;
var booleanWeights = new Map(Object.keys({
  nobrace: 0,
  nocomment: 0,
  nonegate: 0,
  noglobstar: 0,
  noext: 0,
  nonull: 0,
  partial: 0,
  dot: 0,
  nocase: 0,
  nocaseMagicOnly: 0,
  magicalBraces: 0,
  matchBase: 0,
  flipNegate: 0,
  preserveMultipleSlashes: 0,
  windowsNoMagicRoot: 0
}).map((k, i) => [k, 24 * 3 ** i]));
var optionsKey = (o) => {
  let n = 0;
  let wpe = false;
  for (const k in o) {
    const v = o[k];
    switch (k) {
      // the same test as the Minimatch constructor
      case "windowsPathsNoEscape":
        if (v)
          wpe = true;
        break;
      case AWE_KEY:
        if (v === false)
          wpe = true;
        break;
      case "platform": {
        const p = v || defaultPlatform;
        if (p === defaultPlatform)
          break;
        if (p === "darwin")
          n += 3;
        else if (p === "win32")
          n += 6;
        else if (p === "linux")
          n += 9;
        else
          return JSON.stringify(o);
        break;
      }
      case "optimizationLevel":
        if (v === void 0)
          break;
        n += v >= 2 ? 1 : v >= 1 ? 0 : 2;
        break;
      case "braceExpandMax":
        if (v !== void 0 && v !== DEFAULT_BRACE_EXPAND_MAX) {
          return JSON.stringify(o);
        }
        break;
      case "maxGlobstarRecursion":
        if (v !== void 0 && v !== DEFAULT_GLOB_STAR_RECURSION_MAX) {
          return JSON.stringify(o);
        }
        break;
      case "normalize":
        if (v !== void 0)
          return JSON.stringify(o);
        break;
      default:
        n += (booleanWeights.get(k) ?? 0) * tri(v);
    }
  }
  return wpe ? n + 12 : n;
};
var copyOptions = (o) => {
  const copy = {};
  for (const k in o)
    copy[k] = o[k];
  return copy;
};
var cachedMinimatch = (pattern, options) => {
  const key = options ? optionsKey(options) : 0;
  let mm = cache.get(key)?.get(pattern);
  if (mm)
    return mm;
  mm = oldCache.get(key)?.get(pattern) ?? new Minimatch(pattern, copyOptions(options));
  const weight = cacheWeight(mm);
  if (weight > cacheMaxEntryWeight)
    return mm;
  if (cacheSize >= cacheMax || cacheTotalWeight + weight > cacheMaxWeight) {
    oldCache = cache;
    cache = /* @__PURE__ */ new Map();
    cacheSize = 0;
    cacheTotalWeight = 0;
  }
  let byPattern = cache.get(key);
  if (!byPattern)
    cache.set(key, byPattern = /* @__PURE__ */ new Map());
  byPattern.set(pattern, mm);
  cacheSize++;
  cacheTotalWeight += weight;
  return mm;
};
var defaultPlatform = typeof process === "object" && process ? process.env?.__MINIMATCH_TESTING_PLATFORM__ || process.platform : "posix";
var path = {
  win32: { sep: "\\" },
  posix: { sep: "/" }
};
var sep = defaultPlatform === "win32" ? path.win32.sep : path.posix.sep;
minimatch.sep = sep;
var GLOBSTAR = /* @__PURE__ */ Symbol("globstar **");
minimatch.GLOBSTAR = GLOBSTAR;
var filter = (pattern, options) => {
  let mm;
  return (p) => (mm ??= cachedMinimatch(pattern, options)).match(p);
};
minimatch.filter = filter;
var ext = (a, b = {}) => Object.assign({}, a, b);
var defaults = (def) => {
  if (!def || typeof def !== "object" || !Object.keys(def).length) {
    return minimatch;
  }
  const orig = minimatch;
  const m = (p, pattern, options = {}) => orig(p, pattern, ext(def, options));
  return Object.assign(m, {
    Minimatch: class Minimatch extends orig.Minimatch {
      constructor(pattern, options = {}) {
        super(pattern, ext(def, options));
      }
      static defaults(options) {
        return orig.defaults(ext(def, options)).Minimatch;
      }
    },
    unescape: (s, options = {}) => orig.unescape(s, ext(def, options)),
    escape: (s, options = {}) => orig.escape(s, ext(def, options)),
    filter: (pattern, options = {}) => orig.filter(pattern, ext(def, options)),
    defaults: (options) => orig.defaults(ext(def, options)),
    braceExpand: (pattern, options = {}) => orig.braceExpand(pattern, ext(def, options)),
    match: (list, pattern, options = {}) => orig.match(list, pattern, ext(def, options)),
    sep: orig.sep,
    GLOBSTAR
  });
};
minimatch.defaults = defaults;
var braceExpand = (pattern, options = {}) => {
  assertValidPattern(pattern);
  if (options.nobrace || !/\{(?:(?!\{).)*\}/.test(pattern)) {
    return [pattern];
  }
  let p = pattern.replace(/\\\\/g, "\\\\\\\\");
  if (options.windowsPathsNoEscape || options[AWE_KEY] === false) {
    p = p.replace(/\[([{}])\]/g, "[\\$1]");
  }
  return expand(p, { max: options.braceExpandMax });
};
minimatch.braceExpand = braceExpand;
var RANGE_MIN = 100;
var rangeRe = /(?<![\\$])\{(-?\d+)\.\.(-?\d+)\}/g;
var inRepeatOrNegExt = (portion, mark) => {
  const stack = [];
  for (let i = 0; i < portion.length; i++) {
    const c = portion.charAt(i);
    if (c === "\\") {
      i++;
    } else if (c === mark) {
      if (stack.some((t) => t !== "@" && t !== "?"))
        return true;
    } else if (portion.charAt(i + 1) === "(" && "!?+*@".includes(c)) {
      stack.push(c);
      i++;
    } else if (c === ")") {
      stack.pop();
    }
  }
  return false;
};
var match = (list, pattern, options = {}) => {
  const mm = new Minimatch(pattern, options);
  list = list.filter((f) => mm.match(f));
  if (mm.options.nonull && !list.length) {
    list.push(pattern);
  }
  return list;
};
minimatch.match = match;
var globMagic = /[?*]|[+@!]\(.*?\)|\[|\]/;
var classEnd = (pattern, start) => {
  let i = start + 1;
  if (pattern.charAt(i) === "!" || pattern.charAt(i) === "^")
    i++;
  let sawStart = false;
  for (; i < pattern.length; i++) {
    const c = pattern.charAt(i);
    if (c === "]" && sawStart)
      return i;
    sawStart = true;
    if (c === "\\")
      i++;
  }
  return -1;
};
var literal = (pattern, noext) => {
  if (!noext && (pattern === "+()" || pattern === "@()"))
    return pattern;
  let lit2 = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern.charAt(i);
    if (c === "\\") {
      lit2 += pattern.charAt(++i) || c;
    } else if (c === "*" || c === "?") {
      return void 0;
    } else if (c === "[") {
      const close = classEnd(pattern, i);
      if (close === -1) {
        lit2 += c;
        continue;
      }
      let body = pattern.slice(i + 1, close);
      if (body.startsWith("\\"))
        body = body.slice(1);
      if ([...body].length !== 1 || "!^".includes(pattern.charAt(i + 1))) {
        return void 0;
      }
      lit2 += body;
      i = close;
    } else if (!noext && "+@!".includes(c) && pattern.charAt(i + 1) === "(" && pattern.includes(")", i + 2)) {
      return void 0;
    } else {
      lit2 += c;
    }
  }
  return lit2;
};
var MAX_EXTGLOBS = 256;
var extglobCount = (pattern) => {
  let n = 0;
  for (let i = 0; i < pattern.length - 1; i++) {
    const c = pattern.charAt(i);
    if (c === "\\") {
      i++;
    } else if ("+@!?*".includes(c) && pattern.charAt(i + 1) === "(") {
      n++;
      i++;
    }
  }
  return n;
};
var assertValidExtglobs = (pattern) => {
  if (extglobCount(pattern) > MAX_EXTGLOBS) {
    throw new TypeError("pattern has too many extglobs");
  }
};
var extSafe = (pattern) => {
  if (/^[?*+@]\(\)$/.test(pattern) || pattern.includes("[:"))
    return false;
  let depth = 0;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern.charAt(i);
    if (c === "\\") {
      if (++i === pattern.length)
        return false;
    } else if (c === "[") {
      const close = classEnd(pattern, i);
      if (close !== -1)
        i = close;
    } else if ("+@!?*".includes(c) && pattern.charAt(i + 1) === "(") {
      depth++;
      i++;
    } else if (c === ")") {
      if (!depth--)
        return false;
    } else if (c === "|" && !depth) {
      return false;
    }
  }
  return !depth;
};
var lastSplit;
var lastChecked;
var portionMatch = (p, f) => typeof p === "string" ? f === p : f !== "" && p.testUnchecked(f);
var endIndex = (p, last, lastStart, prev, prevStart) => portionMatch(p, last) ? lastStart : prev !== void 0 && portionMatch(p, prev) ? prevStart : -1;
var isDots = (p) => p === "." || p === "..";
var isDrive = (p) => typeof p === "string" && /^[a-z]:$/i.test(p);
var isLongUNC = (p) => typeof p === "string" && /^unc$/i.test(p);
var uncHost = (p) => {
  if (p[0] !== "" || p[1] !== "")
    return -1;
  const h = p[2] !== "?" ? 2 : isLongUNC(p[3]) ? 4 : -1;
  const host = p[h];
  const share = p[h + 1];
  return h !== -1 && host !== void 0 && host !== "" && host !== GLOBSTAR && share !== void 0 && share !== "" && share !== GLOBSTAR ? h : -1;
};
var walkable = (p, dot) => !isDots(p) && (dot || !p.startsWith("."));
var dotPortion = (f, start, end, dot, sep2) => {
  for (let k = start; k < end; ) {
    if (f.charCodeAt(k) === 46) {
      if (!dot)
        return true;
      const n = f.charCodeAt(k + 1) === 46 ? k + 2 : k + 1;
      if (n >= end || isSep(f.charCodeAt(n), sep2))
        return true;
    }
    const s = nextSep(f, k, sep2);
    if (s === -1)
      return false;
    k = s + 1;
    while (k < end && isSep(f.charCodeAt(k), sep2))
      k++;
  }
  return false;
};
var isSep = (c, sep2) => sep2 === "/" ? c === 47 : sep2 === "\\" ? c === 92 : c === 47 || c === 92;
var nextSep = (f, from, sep2) => {
  if (sep2 !== "both")
    return f.indexOf(sep2, from);
  const s = f.indexOf("/", from);
  const b = f.indexOf("\\", from);
  return s === -1 ? b : b === -1 ? s : Math.min(s, b);
};
var lastSep = (f, from, sep2) => sep2 !== "both" ? f.lastIndexOf(sep2, from) : Math.max(f.lastIndexOf("/", from), f.lastIndexOf("\\", from));
var PENDING = {};
var Minimatch = class {
  options;
  set;
  pattern;
  windowsPathsNoEscape;
  nonegate;
  negate;
  comment;
  empty;
  preserveMultipleSlashes;
  partial;
  globSet;
  globParts;
  nocase;
  isWindows;
  platform;
  windowsNoMagicRoot;
  maxGlobstarRecursion;
  // the path can be checked against the last portion, and the string
  // portions, of each row before it is split. See #canMatch.
  #endCheck;
  #literalCheck;
  // level 2 resolves `.` and `..` portions in the path
  #level2;
  // the unicode normalization form, if any
  #form;
  // the string portions of each row in the set
  #literals = [];
  // the rows that #canMatch can match without splitting the path
  #shapes = [];
  // the rows whose last portion can be checked against the path's
  #endRows = [];
  // brace expansion can make the same portion in many rows, so they
  // share one Matcher, and the states that it caches
  #matchers = /* @__PURE__ */ new Map();
  // parse() returns PENDING in place of a Matcher
  #pending = false;
  // the char that marks numeric ranges in globSet, if any
  #rangeMark;
  // the GlobstarParts of each pattern row, by start index and partial
  #globstarParts = /* @__PURE__ */ new WeakMap();
  constructor(pattern, options = {}) {
    assertValidPattern(pattern);
    options = options || {};
    this.options = options;
    this.maxGlobstarRecursion = options.maxGlobstarRecursion ?? DEFAULT_GLOB_STAR_RECURSION_MAX;
    this.pattern = pattern;
    this.platform = options.platform || defaultPlatform;
    this.isWindows = this.platform === "win32";
    this.windowsPathsNoEscape = !!options.windowsPathsNoEscape || options[AWE_KEY] === false;
    if (this.windowsPathsNoEscape) {
      this.pattern = this.pattern.replace(/\\/g, "/");
    }
    this.preserveMultipleSlashes = !!options.preserveMultipleSlashes;
    this.negate = false;
    this.nonegate = !!options.nonegate;
    this.comment = false;
    this.empty = false;
    this.partial = !!options.partial;
    this.nocase = !!this.options.nocase;
    this.windowsNoMagicRoot = options.windowsNoMagicRoot !== void 0 ? options.windowsNoMagicRoot : !!(this.isWindows && this.nocase);
    this.globSet = [];
    this.globParts = [];
    this.set = [];
    this.#endCheck = !this.preserveMultipleSlashes;
    this.#level2 = (options.optimizationLevel ?? 1) >= 2;
    const n = options.normalize;
    this.#form = n === true ? "NFC" : n || void 0;
    this.make();
    const drives = this.set.map((row) => this.#rootIndex(row));
    this.#endRows = this.set.map((row, r) => this.#endCheck && row.length - 1 > drives[r]);
    this.#literals = this.set.map((row, r) => {
      const end = this.#endRows[r] ? row.length - 1 : row.length;
      const lits = row.slice(drives[r] + 1, end).filter((p) => typeof p === "string" && !!p);
      return [...new Set(lits)];
    });
    this.#literalCheck = this.#literals.some((l) => l.length);
    this.#shapes = this.set.map((row, r) => {
      const [p0, p1, p2] = row;
      if (this.#endRows[r] && row.length === 2) {
        if (p0 === GLOBSTAR && p1 !== GLOBSTAR)
          return "tail";
      }
      if (this.#endRows[r] && options.matchBase && row.length === 1 && p0 !== GLOBSTAR && p0 !== "") {
        return "base";
      }
      if (!this.#endCheck || drives[r] !== -1)
        return void 0;
      if (row.length === 3 && p0 === GLOBSTAR && p2 === GLOBSTAR && p1 !== GLOBSTAR && p1 !== "" && // the portion between is only matched below this limit
      this.maxGlobstarRecursion > 0) {
        return "mid";
      }
      if (row.length === 2 && p1 === GLOBSTAR && p0 !== GLOBSTAR && p0 !== "") {
        return "head";
      }
      return void 0;
    });
  }
  // a string portion of a pattern, normalized if the option is set
  #norm(p) {
    return this.#form ? p.normalize(this.#form) : p;
  }
  // On Windows, the index of the last root portion of a row, as
  // #matchRow finds it: 0 for `c:/...`, 3 for `//?/c:/...` and
  // `//host/share/...`, and 5 for `//?/UNC/host/share/...`. Otherwise
  // -1.
  #rootIndex(row) {
    if (!this.isWindows)
      return -1;
    if (isDrive(row[0]))
      return 0;
    const uncDrive = row[0] === "" && row[1] === "" && row[2] === "?" && isDrive(row[3]);
    if (uncDrive)
      return 3;
    const h = uncHost(row);
    return h === -1 ? -1 : h + 1;
  }
  hasMagic() {
    if (this.options.magicalBraces && this.set.length > 1) {
      return true;
    }
    for (const pattern of this.set) {
      for (const part of pattern) {
        if (typeof part !== "string")
          return true;
      }
    }
    return false;
  }
  make() {
    const pattern = this.pattern;
    const options = this.options;
    if (!options.nocomment && pattern.charAt(0) === "#") {
      this.comment = true;
      return;
    }
    if (!pattern) {
      this.empty = true;
      return;
    }
    this.parseNegate();
    this.globSet = [...new Set(this.#expandBraces())];
    const rawGlobParts = this.globSet.map((s) => this.#slashSplit(s));
    this.globParts = this.preprocess(rawGlobParts);
    this.#pending = true;
    let set = this.globParts.map((s, _, __) => {
      if (this.isWindows && this.windowsNoMagicRoot) {
        const n = s[2] === "?" && isLongUNC(s[3]) ? 6 : 4;
        const isUNC = s[0] === "" && s[1] === "" && (s[2] === "?" || !globMagic.test(s[2])) && s.slice(3, n).every((p) => !globMagic.test(p));
        const isDrive2 = /^[a-z]:/i.test(s[0]);
        if (isUNC) {
          return [
            ...s.slice(0, n).map((p) => this.#norm(p)),
            ...s.slice(n).map((ss) => this.parse(ss))
          ];
        } else if (isDrive2) {
          return [
            this.#norm(s[0]),
            ...s.slice(1).map((ss) => this.parse(ss))
          ];
        }
      }
      return s.map((ss) => this.parse(ss));
    });
    this.set = set.filter((s) => s.indexOf(false) === -1);
    if (this.isWindows) {
      for (let i = 0; i < this.set.length; i++) {
        const p = this.set[i];
        if (p[0] === "" && p[1] === "" && this.globParts[i][2] === "?" && (isDrive(p[3]) || isLongUNC(this.globParts[i][3]))) {
          if (isLongUNC(this.globParts[i][3]))
            p[3] = "UNC";
          p[2] = "?";
        }
      }
    }
    if (!options.noext)
      this.mergeRows();
    this.#pending = false;
    this.set.forEach((row, i) => {
      for (let k = 0; k < row.length; k++) {
        if (row[k] === PENDING) {
          row[k] = this.parse(this.globParts[i][k]);
        }
      }
    });
  }
  // Merge rows that only differ in one portion, where each of them
  // is a Matcher, into one row that matches any of them with
  // `@(a|b|...)`. Then a path is only walked once for all of them,
  // for example with `**/*.{js,ts}`.
  mergeRows() {
    let merged = true;
    while (merged) {
      merged = false;
      if (this.set.length < 2)
        return;
      let keys = this.#mergeKeys();
      const len = Math.max(0, ...this.set.map((r) => r.length));
      for (let k = 0; k < len; k++) {
        const groups = /* @__PURE__ */ new Map();
        const R = this.set.length + 1;
        this.set.forEach((row, i) => {
          if (!(row[k] instanceof Matcher || row[k] === PENDING) || !extSafe(this.globParts[i][k])) {
            return;
          }
          const { pre, suf } = keys[i];
          const key = pre[k] * R + suf[k + 1];
          const g = groups.get(key);
          if (g)
            g.push(i);
          else
            groups.set(key, [i]);
        });
        const drop = /* @__PURE__ */ new Set();
        for (const g of groups.values()) {
          if (g.length < 2)
            continue;
          const [first, ...rest] = g;
          const alts = g.map((i) => this.globParts[i][k]);
          const glob = `@(${alts.join("|")})`;
          if (extglobCount(glob) > MAX_EXTGLOBS)
            continue;
          this.globParts[first][k] = glob;
          this.set[first][k] = this.parse(glob);
          for (const i of rest)
            drop.add(i);
        }
        if (drop.size) {
          merged = true;
          this.set = this.set.filter((_, i) => !drop.has(i));
          this.globParts = this.globParts.filter((_, i) => !drop.has(i));
          if (this.set.length < 2)
            return;
          keys = this.#mergeKeys();
        }
      }
    }
  }
  // For each row, number ids for its prefixes and suffixes, such that
  // pre[k] identifies parts[0..k) and suf[k] identifies parts[k..n).
  // Two rows are the same other than at portion k exactly when they
  // have the same pre[k] and suf[k + 1]. This is linear in the size of
  // the rows, where joining the whole row for every k was quadratic.
  #mergeKeys() {
    const partIds = /* @__PURE__ */ new Map();
    const ids = this.globParts.map((parts) => parts.map((s) => {
      let id = partIds.get(s);
      if (id === void 0)
        partIds.set(s, id = partIds.size);
      return id;
    }));
    const P = partIds.size;
    const len = Math.max(0, ...ids.map((r) => r.length));
    const keys = ids.map((r) => ({
      pre: [0],
      suf: new Array(r.length + 1).fill(0)
    }));
    for (let k = 0; k < len; k++) {
      const m = /* @__PURE__ */ new Map();
      ids.forEach((r, i) => {
        if (k >= r.length)
          return;
        const { pre } = keys[i];
        const key = pre[k] * P + r[k];
        let id = m.get(key);
        if (id === void 0)
          m.set(key, id = m.size + 1);
        pre.push(id);
      });
    }
    for (let k = len - 1; k >= 0; k--) {
      const m = /* @__PURE__ */ new Map();
      ids.forEach((r, i) => {
        if (k >= r.length)
          return;
        const { suf } = keys[i];
        const key = suf[k + 1] * P + r[k];
        let id = m.get(key);
        if (id === void 0)
          m.set(key, id = m.size + 1);
        suf[k] = id;
      });
    }
    return keys;
  }
  // various transforms to equivalent pattern sets that are
  // faster to process in a filesystem walk.  The goal is to
  // eliminate what we can, and push all ** patterns as far
  // to the right as possible, even if it increases the number
  // of patterns that we have to process.
  preprocess(globParts) {
    if (this.options.noglobstar) {
      for (const partset of globParts) {
        for (let j = 0; j < partset.length; j++) {
          if (partset[j] === "**") {
            partset[j] = "*";
          }
        }
      }
    }
    const { optimizationLevel = 1 } = this.options;
    if (optimizationLevel >= 2) {
      globParts = this.firstPhasePreProcess(globParts);
      globParts = this.secondPhasePreProcess(globParts);
    } else if (optimizationLevel >= 1) {
      globParts = this.levelOneOptimize(globParts);
    } else {
      globParts = this.adjascentGlobstarOptimize(globParts);
    }
    return globParts;
  }
  // just get rid of adjascent ** portions
  adjascentGlobstarOptimize(globParts) {
    return globParts.map((parts) => {
      let gs = -1;
      while (-1 !== (gs = parts.indexOf("**", gs + 1))) {
        let i = gs;
        while (parts[i + 1] === "**") {
          i++;
        }
        if (i !== gs) {
          parts.splice(gs, i - gs);
        }
      }
      return parts;
    });
  }
  // get rid of adjascent ** and resolve .. portions
  levelOneOptimize(globParts) {
    return globParts.map((parts) => {
      const root = this.#rootIndex(parts) + 1;
      parts = parts.reduce((set, part) => {
        const prev = set[set.length - 1];
        if (part === "**" && prev === "**") {
          return set;
        }
        if (part === "..") {
          if (set.length > root && prev && prev !== ".." && prev !== "." && prev !== "**") {
            set.pop();
            return set;
          }
        }
        set.push(part);
        return set;
      }, []);
      return parts.length === 0 ? [""] : parts;
    });
  }
  // Check the path against each row before it is split. 'no' if no
  // row can match, so it does not need to be split. 'yes' if a row of
  // `**` and one more portion matches. 'maybe' if it must be split to
  // know. None of this applies with partial, where the path can end
  // before the row does.
  //
  // On Windows, `\` is a separator in the path too, and the portions of
  // a row up to its drive letter or UNC share are not checked (see
  // #rootIndex).
  //
  // Each string portion of a row must be a portion of the path, so the
  // path must contain it. Level 2 can only take portions out of the
  // path, so this is still true then.
  //
  // The last portion of a row must match the last portion of the path,
  // or the one before a trailing `/` (as a/* and a/**/* match a/b/).
  // This does not apply to rows that end in **, rows that end in a
  // root, or preserveMultipleSlashes (which can leave more
  // than one '' at the end). At level 2, it does not apply if that
  // portion is `.` or `..`, which can be
  // resolved away. Level 2 only takes other portions out of the
  // middle of the path.
  //
  // A row of `**/x` then matches if the ** can walk the portions
  // before the one that x matches, the same as #matchGlobstar. At
  // level 2, this is only known if none of them are `.` or `..`, so
  // that the path does not change when it is resolved.
  #canMatch(f) {
    const sep2 = !this.isWindows || !f.includes("\\") ? "/" : f.includes("/") ? "both" : "\\";
    let ends = this.#endCheck ? 0 : -1;
    let last = "";
    let lastStart = 0;
    let prev;
    let prevStart = 0;
    const dot = !!this.options.dot;
    ROWS: for (let r = 0; r < this.set.length; r++) {
      const row = this.set[r];
      const p = row[row.length - 1];
      let end = ends !== -1 && this.#endRows[r] && p !== GLOBSTAR;
      if (end && ends === 0) {
        const i = lastSep(f, f.length, sep2);
        lastStart = i + 1;
        last = f.slice(lastStart);
        if (last === "" && i >= 0) {
          let j = i;
          while (j > 0 && isSep(f.charCodeAt(j - 1), sep2))
            j--;
          prevStart = j === 0 ? 0 : lastSep(f, j - 1, sep2) + 1;
          prev = f.slice(prevStart, j);
        }
        const resolves = this.#level2 && (isDots(last) || last === "" && prev !== void 0 && isDots(prev));
        ends = resolves ? -1 : 1;
        end = !resolves;
      }
      let tailStart = -1;
      if (end && typeof p === "string") {
        tailStart = endIndex(p, last, lastStart, prev, prevStart);
        if (tailStart === -1)
          continue;
      }
      if (this.#literalCheck) {
        for (const l of this.#literals[r]) {
          if (!f.includes(l))
            continue ROWS;
        }
      }
      if (end && typeof p === "object") {
        tailStart = endIndex(p, last, lastStart, prev, prevStart);
        if (tailStart === -1)
          continue;
      }
      const shape = this.#shapes[r];
      if (shape === "base" && end)
        return "yes";
      if (shape === "tail" && end) {
        if (this.#level2 && dotPortion(f, 0, tailStart, true, sep2)) {
          return "maybe";
        }
        if (!dotPortion(f, 0, tailStart, dot, sep2))
          return "yes";
        continue;
      }
      if (shape === "mid" || shape === "head") {
        const m = this.#walk(f, row, shape === "head", dot, sep2);
        if (m !== "no")
          return m;
        continue;
      }
      return "maybe";
    }
    return "no";
  }
  // Match a row of a known shape against the split path, the same as
  // #matchGlobstar and #matchGlobStarBodySections do. None of these
  // rows have a drive letter, so they start at the first portion.
  #matchShape(file, row, shape) {
    const dot = !!this.options.dot;
    const n = file.length;
    if (shape === "head") {
      if (n < 2 || !portionMatch(row[0], file[0])) {
        return false;
      }
      for (let i = 1; i < n; i++)
        if (!walkable(file[i], dot))
          return false;
      return true;
    }
    const x = row[1];
    if (shape === "tail") {
      let t = n - 1;
      if (!portionMatch(x, file[t])) {
        if (file[t] !== "" || n === 1 || !portionMatch(x, file[--t])) {
          return false;
        }
      }
      for (let i = 0; i < t; i++)
        if (!walkable(file[i], dot))
          return false;
      return true;
    }
    for (let k = 0; k < n; k++) {
      if (portionMatch(x, file[k]) && k + 1 < n) {
        let i = k + 1;
        while (i < n && walkable(file[i], dot))
          i++;
        if (i === n)
          return true;
      }
      if (!walkable(file[k], dot))
        return false;
    }
    return false;
  }
  // Match a row of `**/x/**` or `x/**` against the path, the same as
  // #matchGlobstar and #matchGlobStarBodySections do once it is split.
  // x must match a portion (the first one, for `x/**`), the ** before
  // it must be able to walk the portions before that one, and there
  // must be a portion after it, which the ** after it can walk. At
  // level 2, this is only known if no portion is `.` or `..`.
  #walk(f, row, head, dot, sep2) {
    if (this.#level2 && dotPortion(f, 0, f.length, true, sep2))
      return "maybe";
    const x = row[head ? 0 : 1];
    let s = 0;
    for (let e = nextSep(f, s, sep2); e !== -1; e = nextSep(f, s, sep2)) {
      let next = e + 1;
      while (next < f.length && isSep(f.charCodeAt(next), sep2))
        next++;
      const hit = typeof x === "string" ? e - s === x.length && f.startsWith(x, s) : e > s && x.testUnchecked(f.slice(s, e));
      if (hit && !dotPortion(f, next, f.length, dot, sep2))
        return "yes";
      if (head || dotPortion(f, s, next, dot, sep2))
        return "no";
      s = next;
    }
    return "no";
  }
  // the last split, if it was the same path with the same split
  // settings
  #cachedSplit(f) {
    const last = lastSplit;
    return last?.f === f && last.isWindows === this.isWindows && last.preserveMultipleSlashes === this.preserveMultipleSlashes && last.normalize === this.#form ? last : void 0;
  }
  // split a path for match(), and keep the parts for the next call
  #split(f) {
    const { isWindows, preserveMultipleSlashes } = this;
    let parts = this.#slashSplit(isWindows ? f.split("\\").join("/") : f);
    const normalize2 = this.#form;
    if (normalize2)
      parts = parts.map((p) => p.normalize(normalize2));
    lastSplit = {
      f,
      isWindows,
      preserveMultipleSlashes,
      normalize: normalize2,
      parts
    };
    return lastSplit;
  }
  // resolve `.` and `..` portions of a path, for level 2
  #levelTwoFileOptimize(file) {
    const parts = [...file];
    let didSomething = false;
    do {
      didSomething = false;
      if (!this.preserveMultipleSlashes) {
        for (let i = 1; i < parts.length - 1; i++) {
          const p = parts[i];
          if (i === 1 && p === "" && parts[0] === "")
            continue;
          if (p === "." || p === "") {
            didSomething = true;
            parts.splice(i, 1);
            i--;
          }
        }
        if (parts[0] === "." && parts.length === 2 && (parts[1] === "." || parts[1] === "")) {
          didSomething = true;
          parts.pop();
        }
      }
      const root = this.#rootIndex(parts) + 1;
      let dd = root;
      while (-1 !== (dd = parts.indexOf("..", dd + 1))) {
        const p = parts[dd - 1];
        if (p && p !== "." && p !== ".." && p !== "**") {
          didSomething = true;
          parts.splice(dd - 1, 2);
          dd = Math.max(dd - 2, root);
        }
      }
    } while (didSomething);
    return parts.length === 0 ? [""] : parts;
  }
  // First phase: single-pattern processing
  // <pre> is 1 or more portions
  // <rest> is 1 or more portions
  // <p> is any portion other than ., .., '', or **
  // <e> is . or ''
  //
  // **/.. is *brutal* for filesystem walking performance, because
  // it effectively resets the recursive walk each time it occurs,
  // and ** cannot be reduced out by a .. pattern part like a regexp
  // or most strings (other than .., ., and '') can be.
  //
  // <pre>/**/../<p>/<p>/<rest> -> {<pre>/../<p>/<p>/<rest>,<pre>/**/<p>/<p>/<rest>}
  // <pre>/<e>/<rest> -> <pre>/<rest>
  // <pre>/<p>/../<rest> -> <pre>/<rest>
  // **/**/<rest> -> **/<rest>
  //
  // **/*/<rest> -> */**/<rest> <== not valid because ** doesn't follow
  // this WOULD be allowed if ** did follow symlinks, or * didn't
  firstPhasePreProcess(globParts) {
    const { braceExpandMax = DEFAULT_BRACE_EXPAND_MAX } = this.options;
    let splitCells = 0;
    const maxSplitCells = 1e6;
    let didSomething = false;
    do {
      didSomething = false;
      for (let parts of globParts) {
        let gs = -1;
        while (-1 !== (gs = parts.indexOf("**", gs + 1))) {
          let gss = gs;
          while (parts[gss + 1] === "**") {
            gss++;
          }
          if (gss > gs) {
            parts.splice(gs + 1, gss - gs);
          }
          let next = parts[gs + 1];
          const p = parts[gs + 2];
          const p2 = parts[gs + 3];
          if (next !== "..")
            continue;
          if (!p || p === "." || p === ".." || !p2 || p2 === "." || p2 === "..") {
            continue;
          }
          const addedCells = parts.length - 1;
          if (globParts.length >= braceExpandMax || splitCells + addedCells > maxSplitCells) {
            throw new RangeError(`optimizationLevel 2: too many patterns from '**/..'`);
          }
          didSomething = true;
          parts.splice(gs, 1);
          const other = parts.slice(0);
          other[gs] = "**";
          splitCells += addedCells;
          globParts.push(other);
          gs--;
        }
        if (!this.preserveMultipleSlashes) {
          for (let i = 1; i < parts.length - 1; i++) {
            const p = parts[i];
            if (i === 1 && p === "" && parts[0] === "")
              continue;
            if (p === "." || p === "") {
              didSomething = true;
              parts.splice(i, 1);
              i--;
            }
          }
          if (parts[0] === "." && parts.length === 2 && (parts[1] === "." || parts[1] === "")) {
            didSomething = true;
            parts.pop();
          }
        }
        const root = this.#rootIndex(parts) + 1;
        let dd = root;
        while (-1 !== (dd = parts.indexOf("..", dd + 1))) {
          const p = parts[dd - 1];
          if (p && p !== "." && p !== ".." && p !== "**") {
            didSomething = true;
            const needDot = dd === 1 && parts[dd + 1] === "**";
            const splin = needDot ? ["."] : [];
            parts.splice(dd - 1, 2, ...splin);
            if (parts.length === 0)
              parts.push("");
            dd = Math.max(dd - 2, root);
          }
        }
      }
    } while (didSomething);
    return globParts;
  }
  // second phase: multi-pattern dedupes
  // {<pre>/<rest>,<pre>/<rest>} -> <pre>/<rest>
  // {<pre>/*/<rest>,<pre>/<p>/<rest>} -> <pre>/*/<rest>
  secondPhasePreProcess(globParts) {
    const keys = /* @__PURE__ */ new Set();
    const rows = globParts.filter((parts) => {
      const key = parts.join("/");
      if (keys.has(key))
        return false;
      keys.add(key);
      return true;
    });
    const stars = /* @__PURE__ */ new Map();
    for (const parts of rows) {
      const s = [];
      for (let i = 0; i < parts.length; i++) {
        if (parts[i] === "*")
          s.push(i);
      }
      if (s.length)
        stars.set(s.join(","), s);
    }
    if (!stars.size || rows.length * stars.size > 1e5)
      return rows;
    const { dot } = this.options;
    return rows.filter((parts) => {
      for (const s of stars.values()) {
        if (s[s.length - 1] >= parts.length)
          continue;
        const c = [...parts];
        let ok = true;
        let changed = false;
        for (const i of s) {
          const p = parts[i];
          if (p === "*")
            continue;
          if (!p || p === "**" || !dot && p.startsWith(".")) {
            ok = false;
            break;
          }
          c[i] = "*";
          changed = true;
        }
        if (ok && changed && keys.has(c.join("/")))
          return false;
      }
      return true;
    });
  }
  parseNegate() {
    if (this.nonegate)
      return;
    const pattern = this.pattern;
    let negate = false;
    let negateOffset = 0;
    for (let i = 0; i < pattern.length && pattern.charAt(i) === "!"; i++) {
      negate = !negate;
      negateOffset++;
    }
    if (negateOffset)
      this.pattern = pattern.slice(negateOffset);
    this.negate = negate;
  }
  // Match the parts of a path against one row of the set. `resolved`
  // is the parts after level 2 resolves `.` and `..` in them, or the
  // same parts below level 2. Set partial to true to test if, for
  // example, "/a/b" matches the start of "/*/b/*/d". Partial means, if
  // you run out of file before you run out of pattern, then that's
  // fine, as long as all the parts match.
  #matchRow(file, resolved, pattern, partial) {
    let fileStartIndex = 0;
    let patternStartIndex = 0;
    const fh = this.isWindows ? uncHost(resolved) : -1;
    const ph = fh === -1 ? -1 : uncHost(pattern);
    if (ph !== -1) {
      const host = pattern[ph];
      const share = pattern[ph + 1];
      if (typeof host !== "string" || typeof share !== "string") {
        fileStartIndex = fh;
        patternStartIndex = ph;
      } else if (resolved[fh].toLowerCase() === host.toLowerCase() && resolved[fh + 1].toLowerCase() === share.toLowerCase()) {
        fileStartIndex = fh + 2;
        patternStartIndex = ph + 2;
      }
    } else if (this.isWindows) {
      const fileDrive = typeof file[0] === "string" && /^[a-z]:$/i.test(file[0]);
      const fileUNC = !fileDrive && file[0] === "" && file[1] === "" && file[2] === "?" && /^[a-z]:$/i.test(file[3]);
      const patternDrive = typeof pattern[0] === "string" && /^[a-z]:$/i.test(pattern[0]);
      const patternUNC = !patternDrive && pattern[0] === "" && pattern[1] === "" && pattern[2] === "?" && typeof pattern[3] === "string" && /^[a-z]:$/i.test(pattern[3]);
      const fdi = fileUNC ? 3 : fileDrive ? 0 : void 0;
      const pdi = patternUNC ? 3 : patternDrive ? 0 : void 0;
      if (typeof fdi === "number" && typeof pdi === "number") {
        const [fd, pd] = [
          file[fdi],
          pattern[pdi]
        ];
        if (fd.toLowerCase() === pd.toLowerCase()) {
          patternStartIndex = pdi + 1;
          fileStartIndex = fdi + 1;
        }
      }
    }
    file = resolved;
    if (pattern.includes(GLOBSTAR)) {
      return this.#matchGlobstar(file, pattern, partial, fileStartIndex, patternStartIndex);
    }
    return this.#matchOne(file, pattern, partial, fileStartIndex, patternStartIndex);
  }
  #matchGlobstar(file, pattern, partial, fileIndex, patternIndex) {
    const { head, body, tail, segments } = this.#getGlobstarParts(pattern, partial, patternIndex);
    if (head.length) {
      const headEnd = fileIndex + head.length;
      if (!this.#matchOne(file, head, partial, fileIndex, 0, headEnd)) {
        return false;
      }
      fileIndex += head.length;
      patternIndex += head.length;
    }
    let fileTailMatch = 0;
    if (tail.length) {
      if (tail.length + fileIndex > file.length)
        return false;
      let tailStart = file.length - tail.length;
      if (this.#matchOne(file, tail, partial, tailStart, 0)) {
        fileTailMatch = tail.length;
      } else {
        if (file[file.length - 1] !== "" || fileIndex + tail.length === file.length) {
          return false;
        }
        tailStart--;
        if (!this.#matchOne(file, tail, partial, tailStart, 0)) {
          return false;
        }
        fileTailMatch = tail.length + 1;
      }
    }
    if (!body.length) {
      let sawSome = !!fileTailMatch;
      for (let i = fileIndex; i < file.length - fileTailMatch; i++) {
        const f = String(file[i]);
        sawSome = true;
        if (f === "." || f === ".." || !this.options.dot && f.startsWith(".")) {
          return false;
        }
      }
      return partial || sawSome;
    }
    return !!this.#matchGlobStarBodySections(file, segments, file.length - fileTailMatch, fileIndex, 0, partial, 0, !!fileTailMatch, /* @__PURE__ */ new Set());
  }
  // Split the pattern into head, tail, and middle of ** delimited
  // parts. The tail has to be at the end, and the others just have to
  // be found in order from the head. These only depend on the pattern
  // row, so they are kept for the next path.
  #getGlobstarParts(pattern, partial, patternIndex) {
    let byStart = this.#globstarParts.get(pattern);
    if (!byStart) {
      byStart = [];
      this.#globstarParts.set(pattern, byStart);
    }
    const key = patternIndex * 2 + (partial ? 1 : 0);
    const found = byStart[key];
    if (found)
      return found;
    const firstgs = pattern.indexOf(GLOBSTAR, patternIndex);
    const lastgs = pattern.lastIndexOf(GLOBSTAR);
    const head = pattern.slice(patternIndex, firstgs);
    const body = pattern.slice(firstgs + 1, partial ? void 0 : lastgs);
    const tail = partial ? [] : pattern.slice(lastgs + 1);
    const segments = [[[], 0]];
    let current = segments[0];
    let nonGsParts = 0;
    const nonGsPartsSums = [0];
    for (const b of body) {
      if (b === GLOBSTAR) {
        nonGsPartsSums.push(nonGsParts);
        current = [[], 0];
        segments.push(current);
      } else {
        current[0].push(b);
        nonGsParts++;
      }
    }
    segments.forEach((b, i) => {
      b[1] = nonGsParts - nonGsPartsSums[i];
    });
    const parts = { head, body, tail, segments };
    byStart[key] = parts;
    return parts;
  }
  // return false for "nope, not matching"
  // return null for "not matching, cannot keep trying"
  #matchGlobStarBodySections(file, bodySegments, fileLength, fileIndex, bodyIndex, partial, globStarDepth, sawTail, tried) {
    const bs = bodySegments[bodyIndex];
    if (!bs) {
      if (partial) {
        return fileIndex >= fileLength || fileIndex === fileLength - 1 && file[fileIndex] === "";
      }
      for (let i = fileIndex; i < fileLength; i++) {
        sawTail = true;
        const f = file[i];
        if (f === "." || f === ".." || !this.options.dot && f.startsWith(".")) {
          return false;
        }
      }
      return sawTail;
    }
    const [body, need] = bs;
    const after = partial ? fileLength : fileLength - need;
    while (fileIndex <= after) {
      const key = bodyIndex * (file.length + 1) + fileIndex;
      if (tried.has(key))
        return false;
      tried.add(key);
      const m = this.#matchOne(file, body, partial, fileIndex, 0, fileIndex + body.length);
      if (m && globStarDepth < this.maxGlobstarRecursion) {
        const sub = this.#matchGlobStarBodySections(file, bodySegments, fileLength, fileIndex + body.length, bodyIndex + 1, partial, globStarDepth + 1, sawTail, tried);
        if (sub !== false) {
          return sub;
        }
      }
      if (fileIndex === after)
        break;
      const f = file[fileIndex];
      if (f === "." || f === ".." || !this.options.dot && f.startsWith(".")) {
        return false;
      }
      fileIndex++;
    }
    return partial || null;
  }
  #matchOne(file, pattern, partial, fileIndex, patternIndex, fileEnd = file.length) {
    let fi;
    let pi;
    let pl;
    let fl;
    for (fi = fileIndex, pi = patternIndex, fl = Math.min(fileEnd, file.length), pl = pattern.length; fi < fl && pi < pl; fi++, pi++) {
      let p = pattern[pi];
      let f = file[fi];
      if (p === false || p === GLOBSTAR) {
        return false;
      }
      if (!portionMatch(p, f))
        return false;
    }
    if (fi === fl && pi === pl) {
      return true;
    } else if (fi === fl) {
      return partial;
    } else if (pi === pl) {
      return fi === fl - 1 && file[fi] === "";
    } else {
      throw new Error("wtf?");
    }
  }
  braceExpand() {
    return braceExpand(this.pattern, this.options);
  }
  // Expand braces, except numeric ranges such as {0..999} with at
  // least RANGE_MIN values. Each of those stays in its pattern as
  // `<mark>0..999<mark>`, for the Matcher to test. If a range might
  // be inside a [...] class, expand all of them instead.
  #expandBraces() {
    const { pattern } = this;
    if (this.options.nobrace)
      return this.braceExpand();
    let code = 57344;
    while (pattern.includes(String.fromCharCode(code))) {
      if (++code > 63743)
        return this.braceExpand();
    }
    const mark = String.fromCharCode(code);
    let found = false;
    const marked = pattern.replace(rangeRe, (m, lo, hi) => {
      const a = Number(lo);
      const b = Number(hi);
      if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || Math.abs(a - b) + 1 < RANGE_MIN) {
        return m;
      }
      found = true;
      return `${mark}${lo}..${hi}${mark}`;
    });
    if (!found)
      return this.braceExpand();
    const set = braceExpand(marked, this.options);
    for (const p of set) {
      for (const portion of p.split("/")) {
        const c = portion.indexOf("[");
        if (c !== -1 && c < portion.lastIndexOf(mark)) {
          return this.braceExpand();
        }
        if (!this.options.noext && inRepeatOrNegExt(portion, mark)) {
          return this.braceExpand();
        }
      }
    }
    this.#rangeMark = mark;
    return set;
  }
  parse(pattern) {
    assertValidPattern(pattern);
    const options = this.options;
    if (pattern === "**")
      return GLOBSTAR;
    if (pattern === "")
      return "";
    const { nocase, nocaseMagicOnly, noext = false, dot, normalize: normalize2 } = options;
    const rangeMark = this.#rangeMark;
    const lit2 = rangeMark && pattern.includes(rangeMark) ? void 0 : literal(pattern, noext);
    if (lit2 !== void 0 && !(nocase && !nocaseMagicOnly && pattern.toUpperCase() !== pattern.toLowerCase())) {
      return this.#norm(lit2);
    }
    if (this.#pending)
      return PENDING;
    let m = this.#matchers.get(pattern);
    if (!m) {
      if (!noext)
        assertValidExtglobs(pattern);
      m = new Matcher(pattern, {
        nocase,
        noext,
        dot,
        normalize: normalize2,
        ...rangeMark && { rangeMark }
      });
      this.#matchers.set(pattern, m);
    }
    return m;
  }
  #slashSplit(p) {
    if (this.preserveMultipleSlashes) {
      return p.split("/");
    } else if (this.isWindows && /^\/\/[^/]+/.test(p)) {
      return ["", ...p.split(/\/+/)];
    } else {
      return p.split(/\/+/);
    }
  }
  match(f, partial = this.partial) {
    if (this.comment) {
      return false;
    }
    if (this.empty) {
      return f === "";
    }
    if (f === "/" && partial) {
      return true;
    }
    const options = this.options;
    let split = this.#cachedSplit(f);
    if (!split) {
      if (!partial && !this.#form && (this.#endCheck || this.#literalCheck) && lastChecked !== f) {
        lastChecked = f;
        const can = this.#canMatch(f);
        if (can === "no")
          return options.flipNegate ? false : this.negate;
        if (can === "yes")
          return options.flipNegate ? true : !this.negate;
      }
      split = this.#split(f);
    }
    const ff = split.parts;
    const resolved = this.#level2 ? split.resolved ??= this.#levelTwoFileOptimize(ff) : ff;
    const set = this.set;
    let filename = ff[ff.length - 1];
    if (!filename) {
      for (let i = ff.length - 2; !filename && i >= 0; i--) {
        filename = ff[i];
      }
    }
    for (let r = 0; r < set.length; r++) {
      const pattern = set[r];
      const shape = partial ? void 0 : this.#shapes[r];
      const hit = shape === "base" ? portionMatch(pattern[0], filename) : shape ? this.#matchShape(resolved, pattern, shape) : options.matchBase && pattern.length === 1 ? this.#matchRow([filename], [filename], pattern, partial) : this.#matchRow(ff, resolved, pattern, partial);
      if (hit) {
        if (options.flipNegate) {
          return true;
        }
        return !this.negate;
      }
    }
    if (options.flipNegate) {
      return false;
    }
    return this.negate;
  }
  static defaults(def) {
    return minimatch.defaults(def).Minimatch;
  }
};
minimatch.Minimatch = Minimatch;
minimatch.escape = escape2;
minimatch.unescape = unescape;

// src/guardrails/engine.ts
var import_yaml = __toESM(require_dist2(), 1);
function loadGuardrails(repoDir) {
  const file = join14(repoDir, ".factory", "guardrails", "guardrails.yaml");
  if (!existsSync7(file)) return { schema: "guardrails/2", guardrails: [] };
  return assertValid("guardrails", import_yaml.default.parse(readFileSync6(file, "utf8")));
}
function matchingGuardrails(list, kind, changedFiles) {
  const norm = changedFiles.map((f) => f.replace(/\\/g, "/").replace(/^\.\//, ""));
  return list.filter((g) => {
    if (g.kind !== kind || g.status !== "active") return false;
    if (norm.length === 0) return true;
    return norm.some((file) => g.paths.some((pat) => minimatch(file, pat, { dot: true })));
  });
}
async function runStaticGuardrails(repoDir, changedFiles, list, env, secrets) {
  const matched = matchingGuardrails(list.guardrails, "static", changedFiles);
  const failures = [];
  for (const g of matched) {
    const res = await runShellCommand(g.command, { cwd: repoDir, env: env ?? {}, secrets: secrets ?? [], timeoutMs: 3e5 });
    if (res.code !== 0) failures.push({ id: g.id, title: g.title, detail: (res.stderr || res.stdout).trim().slice(0, 2e3) });
  }
  return { ok: failures.length === 0, failures };
}
async function runFormalGuardrails(repoDir, changedFiles, list, env, secrets) {
  const matched = matchingGuardrails(list.guardrails, "formal", changedFiles);
  const failures = [];
  for (const g of matched) {
    const timeoutMs = (g.time_limit_s ?? 300) * 1e3;
    const res = await runShellCommand(g.command, { cwd: repoDir, env: env ?? {}, secrets: secrets ?? [], timeoutMs });
    if (res.code !== 0) {
      failures.push({ id: g.id, title: g.title, detail: `Formal check failed:
${(res.stderr || res.stdout).trim().slice(0, 2e3)}` });
      continue;
    }
    const seeded = await runShellCommand(g.seeded_violation_command, { cwd: repoDir, env: env ?? {}, secrets: secrets ?? [], timeoutMs });
    if (seeded.code === 0) {
      failures.push({ id: g.id, title: g.title, detail: "Seeded violation check exited 0 (formal check did not catch seeded bug)." });
    }
  }
  return { ok: failures.length === 0, ran: matched.length, failures };
}
function matchingRuntimeGuardrails(changedFiles, list) {
  return matchingGuardrails(list.guardrails, "runtime", changedFiles);
}
async function runProseGuardrails(opts) {
  const matched = matchingGuardrails(opts.list.guardrails, "prose", opts.changedFiles);
  if (matched.length === 0 || opts.changedFiles.length === 0) return { ok: true, ran: 0, failures: [] };
  const fileSnippets = [];
  const MAX_TOTAL_BYTES = 64e3;
  const MAX_FILE_CHARS = 4e3;
  let totalBytes = 0;
  let truncatedCount = 0;
  for (const rel of opts.changedFiles.slice(0, 30)) {
    const full = join14(opts.repoDir, rel);
    if (!existsSync7(full)) continue;
    try {
      const content = readFileSync6(full, "utf8").slice(0, MAX_FILE_CHARS);
      const snippet = `### ${rel}
\`\`\`
${content}
\`\`\``;
      const snippetBytes = Buffer.byteLength(snippet, "utf8");
      if (totalBytes + snippetBytes > MAX_TOTAL_BYTES && fileSnippets.length > 0) {
        truncatedCount++;
        continue;
      }
      fileSnippets.push(snippet);
      totalBytes += snippetBytes;
    } catch {
    }
  }
  if (fileSnippets.length === 0) return { ok: true, ran: 0, failures: [] };
  if (truncatedCount > 0) {
    fileSnippets.push(`
_(${truncatedCount} additional changed file(s) omitted to stay within prompt budget.)_`);
  }
  const rulesText = matched.map((g) => `- **${g.id}** (${g.title}, paths: ${g.paths.join(", ")}): ${g.rule}`).join("\n");
  const prompt = [
    "Check changed files against repository prose rules.",
    'Report ONLY clear, concrete violations as JSON: {"violations":[{"id":"...","file":"...","detail":"..."}]}.',
    "",
    "## Rules",
    rulesText,
    "",
    "## Changed Files",
    ...fileSnippets
  ].join("\n");
  const ask = async () => {
    if (opts.harness && hasHarnessAuth(opts.harness)) {
      return runOneShotText(opts.harness, {
        systemPrompt: "You check changed files against repository prose rules and output JSON only.",
        userPrompt: prompt,
        model: opts.model,
        maxTokens: 2048,
        cwd: opts.repoDir,
        ...opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}
      });
    }
    const res = await (opts.fetchImpl ?? fetch)("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": opts.apiKey ?? "", "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: opts.model, max_tokens: 2048, messages: [{ role: "user", content: prompt }] })
    });
    if (!res.ok) throw new Error(`Prose gate API call failed with HTTP ${res.status}`);
    const body = await res.json();
    return (body.content ?? []).filter((b) => b.type === "text" && b.text).map((b) => b.text).join("\n");
  };
  let parsed = null;
  let problem = "The reviewer did not give a readable answer.";
  for (let tries = 0; tries < 2 && !parsed; tries++) {
    try {
      parsed = extractProseViolationsJson(await ask());
    } catch (err) {
      problem = (err instanceof Error ? err.message : String(err)).slice(0, 500);
    }
  }
  if (!parsed) {
    return {
      ok: false,
      ran: matched.length,
      failures: [{ id: "prose-error", title: "Prose guardrail check error", detail: `Prose review could not complete: ${problem}` }]
    };
  }
  const failures = (parsed.violations ?? []).map((v) => {
    const rule = matched.find((m) => m.id === v.id);
    return { id: v.id ?? "prose", title: rule?.title ?? v.id ?? "Prose rule", detail: `${v.file ? `${v.file}: ` : ""}${v.detail ?? "Violation detected."}` };
  });
  return { ok: failures.length === 0, ran: matched.length, failures };
}
function extractProseViolationsJson(text) {
  const tryParse = (raw) => {
    try {
      const obj = JSON.parse(raw);
      if (obj !== null && typeof obj === "object" && !Array.isArray(obj) && Array.isArray(obj["violations"])) {
        return obj;
      }
    } catch {
    }
    return null;
  };
  const fenced = /```json\s*([\s\S]*?)```/i.exec(text);
  if (fenced?.[1]) {
    const p = tryParse(fenced[1].trim());
    if (p) return p;
  }
  const direct = tryParse(text.trim());
  if (direct) return direct;
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "{") continue;
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let j = i; j < text.length; j++) {
      const ch = text[j];
      if (inStr) {
        if (esc) {
          esc = false;
          continue;
        }
        if (ch === "\\") {
          esc = true;
          continue;
        }
        if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') {
        inStr = true;
        continue;
      }
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          const p = tryParse(text.slice(i, j + 1));
          if (p) return p;
          break;
        }
      }
    }
  }
  return null;
}
function renderGuardrailsMarkdown(list) {
  const active = list.guardrails.filter((g) => g.status === "active");
  const lines = [
    "# Repository Guardrails",
    "",
    "This file is automatically synced from `.factory/guardrails/guardrails.yaml`.",
    "Run `./.factory/bin/bsf check-local` before pushing to verify static and formal rules locally.",
    ""
  ];
  if (active.length === 0) {
    lines.push("No active guardrails are configured yet.", "");
    return lines.join("\n");
  }
  const sections = [
    ["static", "Static Checks (Automated)"],
    ["formal", "Formal Checks (Automated)"],
    ["runtime", "Runtime Checks (Verified on Running Artifact)"],
    ["prose", "Engineering Practices (Prose Rules)"]
  ];
  for (const [kind, heading] of sections) {
    const items = active.filter((g) => g.kind === kind);
    if (items.length === 0) continue;
    lines.push(`## ${heading}`, "");
    for (const g of items) {
      lines.push(`### ${g.title} (\`${g.id}\`)`);
      lines.push(`- **Paths:** ${g.paths.map((p) => `\`${p}\``).join(", ")}`);
      lines.push(`- **Why:** ${g.why}`);
      if (g.kind === "static") lines.push(`- **Command:** \`${g.command}\``);
      if (g.kind === "formal") lines.push(`- **Command:** \`${g.command}\``);
      if (g.kind === "runtime") lines.push(`- **Check:** ${g.check}`);
      if (g.kind === "prose") lines.push(`- **Rule:** ${g.rule}`);
      lines.push("");
    }
  }
  return lines.join("\n");
}
function writeGuardrailsWithCopy(repoDir, list) {
  assertValid("guardrails", list);
  const dir = join14(repoDir, ".factory", "guardrails");
  mkdirSync7(dir, { recursive: true });
  writeFileSync9(join14(dir, "guardrails.yaml"), import_yaml.default.stringify(list), "utf8");
  writeFileSync9(join14(dir, "GUARDRAILS.md"), renderGuardrailsMarkdown(list), "utf8");
}
function checkDiffPolicy(changedFiles, pipeline, policy) {
  const allowed = new Set(policy.pipelines[pipeline].may_change);
  const violations = [];
  for (const raw of changedFiles) {
    const file = raw.replace(/\\/g, "/").replace(/^\.\//, "");
    const isProtected = policy.paths.protected.some((p) => minimatch(file, p, { dot: true }));
    const isDefinition = policy.paths.definition.some((p) => minimatch(file, p, { dot: true }));
    const isGuardrail = policy.paths.guardrails.some((p) => minimatch(file, p, { dot: true }));
    if (isDefinition) {
      if (!allowed.has("definition")) violations.push(`${file} is a factory definition file and cannot be changed by ${pipeline}.`);
      continue;
    }
    if (isGuardrail) {
      if (!allowed.has("guardrails") && !allowed.has("guardrails:tighten")) violations.push(`${file} is a guardrail file and cannot be changed by ${pipeline}.`);
      continue;
    }
    if (isProtected) violations.push(`${file} is a protected path and requires a trusted human to edit directly.`);
  }
  return { ok: violations.length === 0, violations };
}
function looksLikeSecretValue(s) {
  if (s.length >= 12) return true;
  if (s.length < 8) return false;
  let classes = 0;
  if (/[a-z]/.test(s)) classes++;
  if (/[A-Z]/.test(s)) classes++;
  if (/[0-9]/.test(s)) classes++;
  if (/[^a-zA-Z0-9]/.test(s)) classes++;
  return classes >= 2;
}
function scanDiffForSecrets(diffText, secrets) {
  const hits = [];
  for (const s of secrets) if (looksLikeSecretValue(s) && diffText.includes(s)) hits.push("A secret value from the host environment appeared in the git diff.");
  const patterns = [
    [/-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/, "Private key block found in diff."],
    [/\bsk-ant-[A-Za-z0-9_-]{20,}\b/, "Anthropic API key found in diff."],
    [/\bsk-proj-[A-Za-z0-9_-]{20,}\b/, "OpenAI API key found in diff."],
    [/\bAIza[0-9A-Za-z_-]{35}\b/, "Google API key found in diff."],
    [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/, "Slack token found in diff."],
    [/\bAKIA[0-9A-Z]{16}\b/, "AWS access key ID found in diff."],
    [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/, "GitHub token found in diff."]
  ];
  for (const [pat, msg] of patterns) if (pat.test(diffText)) hits.push(msg);
  return [...new Set(hits)];
}

// src/lib/dataref.ts
var DATA_REF = "refs/factory/data";
var MEDIA_REF = "refs/factory/media";
var RefMoved = class extends Error {
  constructor(ref) {
    super(`${ref} moved while this write was in flight`);
    this.ref = ref;
    this.name = "RefMoved";
  }
  ref;
};
var NO_COMMIT = "0".repeat(40);
var repoIds = /* @__PURE__ */ new WeakMap();
var caches = /* @__PURE__ */ new WeakMap();
function cacheOf(gh) {
  let c = caches.get(gh);
  if (c === void 0) caches.set(gh, c = { trees: /* @__PURE__ */ new Map(), blobs: /* @__PURE__ */ new Map() });
  return c;
}
var DataRefStore = class {
  constructor(gh, ref = DATA_REF) {
    this.gh = gh;
    this.ref = ref;
  }
  gh;
  ref;
  /**
   * While pinned, `head()` answers from the commit pinned instead of asking
   * GitHub, so a command that reads many files (intake, rollup) pays for the
   * ref lookup once, not once per read (fix 2). A write moves the pin to its
   * own commit; a write that finds the ref moved re-pins before retrying.
   */
  pinned = void 0;
  /** Look the head up once and answer every read from it until `unpin()`. */
  async pin() {
    this.pinned = await this.fetchHead();
    return this.pinned;
  }
  unpin() {
    this.pinned = void 0;
  }
  /** The commit the ref points at, or null when the ref does not exist yet. */
  async head() {
    return this.pinned !== void 0 ? this.pinned : this.fetchHead();
  }
  /**
   * Always asks GitHub: the compare-and-swap checks need the real head. Null
   * only when there is no such ref: any other failure is thrown, because
   * "nothing there" read from a refused request makes a command skip its work
   * without a word.
   */
  async fetchHead() {
    const git = this.git();
    if (git !== null) {
      try {
        return await git.head(this.ref);
      } catch (e) {
        this.gh.dropGitData(e.message);
      }
    }
    try {
      const r = await this.gh.get(`${this.base}/git/ref/${this.shortRef}`);
      return r.object.sha;
    } catch (e) {
      const said = e instanceof Error ? e.message : String(e);
      if (/\b404\b|Not Found|HTTP 409|Git Repository is empty/i.test(said)) return null;
      throw e;
    }
  }
  /** The data ref over git, when this client reads it so. Media stays on the API: a fetch would carry every recording. */
  git() {
    return this.ref === DATA_REF && typeof this.gh.gitData === "function" ? this.gh.gitData() : null;
  }
  get base() {
    return `repos/${this.gh.repo}`;
  }
  get shortRef() {
    return this.ref.replace(/^refs\//, "");
  }
  /** Every path on the ref, or the subset under a prefix. */
  async list(prefix2 = "") {
    const head = await this.head();
    if (head === null) return [];
    const tree = await this.treeOf(head);
    const paths = tree.tree.filter((e) => e.type === "blob").map((e) => e.path);
    if (tree.truncated === true) {
      throw new Error(
        `${this.ref} has more entries than one tree listing returns. Run the monthly rollup squash, or read a narrower prefix.`
      );
    }
    return prefix2 === "" ? paths : paths.filter((p) => p.startsWith(prefix2));
  }
  /** One file's text, or null when it is not on the ref. */
  async read(path2) {
    const head = await this.head();
    const text = head === null ? null : await this.readAt(head, path2);
    this.lastRead.set(path2, text);
    return text;
  }
  /**
   * What this store last read at a path: the base a caller's change was made
   * from, so a write can be merged with whatever landed in between rather
   * than overwrite it. Undefined when this store never read it.
   */
  baseOf(path2) {
    return this.lastRead.get(path2);
  }
  /** Record what a commit wrote, as the base for this store's next change. */
  wrote(path2, text) {
    this.lastRead.set(path2, text);
  }
  lastRead = /* @__PURE__ */ new Map();
  /** Blobs this store has made, by their base64 content. */
  madeBlobs = /* @__PURE__ */ new Map();
  /** One file's text as of a given commit on this ref. */
  async readAt(commit, path2) {
    const tree = await this.treeOf(commit);
    const entry = tree.tree.find((e) => e.path === path2 && e.type === "blob");
    if (entry?.sha === void 0 || entry.sha === null) return null;
    const cached = this.blobs.get(entry.sha);
    if (cached !== void 0) return cached;
    const text = await this.blobText(entry.sha);
    this.blobs.set(entry.sha, text);
    return text;
  }
  /**
   * One file's bytes, base64, as of a commit on this ref (an image, a clip).
   * `readAt` returns text, which would spoil a binary file. Null when the
   * commit has no such file. Always over the API: media is not fetched over git.
   */
  async readBase64At(commit, path2) {
    const tree = await this.treeOf(commit);
    const entry = tree.tree.find((e) => e.path === path2 && e.type === "blob");
    if (entry?.sha === void 0 || entry.sha === null) return null;
    const blob = await this.gh.get(`${this.base}/git/blobs/${entry.sha}`);
    return blob.encoding === "base64" ? blob.content.replace(/\s+/g, "") : Buffer.from(blob.content, "utf8").toString("base64");
  }
  async blobText(sha) {
    const local = await this.git()?.blob(sha).catch(() => null);
    if (typeof local === "string") return local;
    const blob = await this.gh.get(`${this.base}/git/blobs/${sha}`);
    return blob.encoding !== "base64" ? blob.content : Buffer.from(blob.content, "base64").toString("utf8");
  }
  // Commits and blobs never change once written, so one command reads each
  // at most once, whichever store asked. Without this every read cost four API
  // calls, and a rollup reading every run and work item ran an App
  // installation out of its hourly limit. The ref's head is still read each
  // time: other writers move it.
  get trees() {
    return cacheOf(this.gh).trees;
  }
  get blobs() {
    return cacheOf(this.gh).blobs;
  }
  /**
   * Read every file under these prefixes, a hundred to a request. A command
   * that reads a month of records one request at a time spends hundreds of the
   * installation's 5,000 an hour, and the factory then stands still until the
   * hour turns. What cannot be read this way is read one by one, as before.
   */
  async preload(prefixes) {
    if (this.git() !== null) return;
    const head = await this.head();
    if (head === null) return;
    const tree = await this.treeOf(head);
    const want = tree.tree.flatMap((e) => e.type === "blob" && e.sha !== null && !this.blobs.has(e.sha) && prefixes.some((p) => e.path.startsWith(p)) ? [e.sha] : []);
    const [owner, name] = this.gh.repo.split("/");
    for (let i = 0; i < want.length; i += 100) {
      const slice = want.slice(i, i + 100);
      const query = `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){${slice.map((sha, k) => `b${k}:object(oid:"${sha}"){... on Blob{text isTruncated isBinary}}`).join(" ")}}}`;
      const r = await this.gh.send("POST", "graphql", { query, variables: { owner, name } }).catch(() => null);
      if (r === null) return;
      slice.forEach((sha, k) => {
        const b = r.data?.repository?.[`b${k}`];
        if (typeof b?.text === "string" && !b.isTruncated && b.isBinary !== true) this.blobs.set(sha, b.text);
      });
    }
  }
  treeOf(commit) {
    let t = this.trees.get(commit);
    if (t === void 0) {
      t = (async () => {
        const local = await this.git()?.tree(commit).catch(() => null);
        if (local) return local;
        const c = await this.gh.get(`${this.base}/git/commits/${commit}`);
        return this.gh.get(`${this.base}/git/trees/${c.tree.sha}?recursive=1`);
      })();
      t.catch(() => this.trees.delete(commit));
      this.trees.set(commit, t);
    }
    return t;
  }
  /**
   * Write a set of files as one commit. Throws RefMoved if another writer got
   * there first, so the caller can re-read and retry rather than clobber.
   */
  async commit(changes, message, onParent) {
    if (changes.length === 0) throw new Error("nothing to commit");
    const parent = onParent === void 0 ? await this.fetchHead() : onParent;
    const baseTree = parent === null ? null : await this.treeOf(parent);
    const present = new Set((baseTree?.tree ?? []).filter((e) => e.type === "blob").map((e) => e.path));
    const entries = [];
    for (const c of changes) {
      if (c.content === null) {
        if (!present.has(c.path)) continue;
        entries.push({ path: c.path, mode: "100644", type: "blob", sha: null });
        continue;
      }
      const content = c.encoding === "base64" ? c.content : Buffer.from(c.content, "utf8").toString("base64");
      let sha = this.madeBlobs.get(content);
      if (sha === void 0) {
        sha = (await this.gh.send("POST", `${this.base}/git/blobs`, { content, encoding: "base64" })).sha;
        if (this.madeBlobs.size > 200) this.madeBlobs.clear();
        this.madeBlobs.set(content, sha);
      }
      entries.push({ path: c.path, mode: "100644", type: "blob", sha });
    }
    if (entries.length === 0) {
      if (parent !== null) return parent;
      throw new Error("nothing to commit");
    }
    const base = baseTree === null ? void 0 : baseTree.sha;
    const tree = await this.gh.send("POST", `${this.base}/git/trees`, {
      tree: entries,
      ...base === void 0 ? {} : { base_tree: base }
    });
    const commit = await this.gh.send("POST", `${this.base}/git/commits`, {
      message,
      tree: tree.sha,
      parents: parent === null ? [] : [parent]
    });
    await this.moveRef(parent, commit.sha);
    if (this.pinned !== void 0) this.pinned = commit.sha;
    return commit.sha;
  }
  /**
   * Point the ref at `to`, but only if it still points at `from` (null: only
   * if it does not exist yet). GitHub checks that and moves the ref in one
   * step (`updateRefs`, `beforeOid`), so a writer that was overtaken is
   * refused instead of replacing the newer write.
   *
   * GitHub answers a stale `beforeOid` with a generic error that has no type
   * ("Something went wrong while executing your query"), so the error's words
   * decide nothing: after any failure the ref is read again. If it no longer
   * points at `from`, another writer got there first and the caller retries on
   * the new head (RefMoved). Otherwise the failure is real and is thrown.
   */
  async moveRef(from, to, force = false) {
    const update = { name: this.ref, afterOid: to, beforeOid: from ?? NO_COMMIT, ...force ? { force: true } : {} };
    try {
      const r = await this.gh.send("POST", "graphql", {
        query: "mutation($repo: ID!, $updates: [RefUpdate!]!) { updateRefs(input: { repositoryId: $repo, refUpdates: $updates }) { clientMutationId } }",
        variables: { repo: await this.repoId(), updates: [update] }
      });
      if (r.errors !== void 0 && r.errors.length > 0) throw new Error(r.errors.map((e) => e.message ?? "").join("; "));
    } catch (err) {
      const current = await this.fetchHead();
      if (current !== from) throw new RefMoved(this.ref);
      throw err;
    }
  }
  /** This repository's GraphQL node id, which `updateRefs` needs. */
  repoId() {
    let id = repoIds.get(this.gh);
    if (id === void 0) {
      const [owner, name] = this.gh.repo.split("/");
      id = this.gh.send("POST", "graphql", {
        query: "query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { id } }",
        variables: { owner, name }
      }).then((r) => {
        const got = r.data?.repository?.id;
        if (typeof got !== "string") throw new Error(`could not read the repository id of ${this.gh.repo}`);
        return got;
      });
      id.catch(() => repoIds.delete(this.gh));
      repoIds.set(this.gh, id);
    }
    return id;
  }
  /**
   * Write files, re-reading and reapplying if another writer got there first.
   * A write that returns has landed: the ref moved only if it still pointed
   * at the commit the write was built on.
   */
  async commitWithRetry(build2, message, attempts = 10) {
    let lastError;
    for (let i = 0; i < attempts; i++) {
      try {
        const parent = await this.fetchHead();
        if (this.pinned !== void 0) this.pinned = parent;
        return await this.commit(await build2(), message, parent);
      } catch (err) {
        if (!(err instanceof RefMoved)) throw err;
        lastError = err;
        await new Promise((r) => setTimeout(r, Math.min(4e3, 150 * 2 ** i) + Math.floor(Math.random() * 250)));
      }
    }
    throw lastError;
  }
  /**
   * Read one JSON file, compute its next value, and write it on the very
   * commit it was read from, retrying from a fresh read if the ref moved.
   * The budget depends on this: two runs reading the same remaining dollar
   * must not both be told yes.
   */
  async updateJson(path2, step, message, attempts = 8) {
    let lastError;
    for (let i = 0; i < attempts; i++) {
      const head = await this.fetchHead();
      const text = head === null ? null : await this.readAt(head, path2);
      const { next, result } = step(text === null ? null : JSON.parse(text));
      if (next === null) return result;
      try {
        await this.commit([{ path: path2, content: `${JSON.stringify(next, null, 2)}
` }], message, head);
        this.lastRead.set(path2, `${JSON.stringify(next, null, 2)}
`);
        return result;
      } catch (err) {
        if (!(err instanceof RefMoved)) throw err;
        lastError = err;
        await new Promise((r) => setTimeout(r, 100 * (i + 1) + Math.floor(Math.random() * 100)));
      }
    }
    throw lastError;
  }
  /**
   * Read several files on one commit, and write what follows from them as one
   * commit on it, retrying from a fresh read if the ref moved. `step` reads
   * through this store, and must be safe to apply again.
   */
  async updateAll(step, message, attempts = 8) {
    let lastError;
    for (let i = 0; i < attempts; i++) {
      const head = await this.pin();
      try {
        const { changes, result } = await step();
        if (changes === null) return result;
        await this.commit(changes, message, head);
        return result;
      } catch (err) {
        if (!(err instanceof RefMoved)) throw err;
        lastError = err;
        await new Promise((r) => setTimeout(r, 100 * (i + 1) + Math.floor(Math.random() * 100)));
      } finally {
        this.unpin();
      }
    }
    throw lastError;
  }
  /**
   * Replace the ref with a single parentless commit holding exactly the paths
   * given, reusing their existing blobs. This is how the media ref is bounded
   * (doc 07): deleting a file in a child commit leaves its blob reachable from
   * history, so the repository keeps paying for it. A parentless commit drops
   * the history, and with it everything not listed.
   *
   * Force is correct and necessary here: the new commit is deliberately not a
   * descendant of the old head. It is only ever used on the media ref. If the
   * ref moved meanwhile, this throws RefMoved and the caller can run it again.
   */
  async replaceWith(keep, message) {
    const head = await this.fetchHead();
    if (head === null) throw new Error(`${this.ref} does not exist`);
    const tree = await this.treeOf(head);
    const bySha = new Map(tree.tree.filter((e) => e.type === "blob").map((e) => [e.path, e.sha]));
    const entries = keep.map((path2) => {
      const sha = bySha.get(path2);
      if (sha === void 0 || sha === null) throw new Error(`${path2} is not on ${this.ref}`);
      return { path: path2, mode: "100644", type: "blob", sha };
    });
    const newTree = await this.gh.send("POST", `${this.base}/git/trees`, {
      tree: entries
    });
    const commit = await this.gh.send("POST", `${this.base}/git/commits`, {
      message,
      tree: newTree.sha,
      parents: []
    });
    await this.moveRef(head, commit.sha, true);
    return commit.sha;
  }
  /** Read and parse a JSON file, or null when it is absent. */
  async readJson(path2) {
    const text = await this.read(path2);
    return text === null ? null : JSON.parse(text);
  }
};

// src/live/live-publisher.ts
var MAX_CHECK_SUMMARY_BYTES = 48 * 1024;
var MAX_LIVE_LINES = 80;
function capCheckSummary(markdown, maxBytes = MAX_CHECK_SUMMARY_BYTES) {
  const buf = Buffer.from(markdown, "utf8");
  if (buf.length <= maxBytes) return markdown;
  const notice = "...[earlier output trimmed for GitHub Check Run; view full output on the Dashboard]\n\n";
  const tailBudget = Math.max(256, maxBytes - Buffer.byteLength(notice, "utf8"));
  return notice + buf.subarray(buf.length - tailBudget).toString("utf8");
}
var LivePublisher = class {
  constructor(opts) {
    this.opts = opts;
    this.liveRef = `refs/factory/live/${opts.id}`;
    this.debounceMs = opts.debounceMs ?? (opts.kind === "chat" ? 1500 : 3500);
  }
  opts;
  liveRef;
  debounceMs;
  stage = "Starting\u2026";
  attempt;
  maxAttempts;
  spentUsd = 0;
  streamingMarkdown = "";
  toolPills = [];
  lines = [];
  timer;
  flushing = Promise.resolve();
  closed = false;
  get refName() {
    return this.liveRef;
  }
  setStage(stage, attempt, maxAttempts) {
    this.stage = stage;
    if (attempt !== void 0) this.attempt = attempt;
    if (maxAttempts !== void 0) this.maxAttempts = maxAttempts;
    this.pushLine({ at: (/* @__PURE__ */ new Date()).toISOString(), kind: "stage", text: stage }, this.spentUsd);
  }
  pushLine(line, spentUsd) {
    this.spentUsd = spentUsd;
    if (line.kind === "text") {
      this.streamingMarkdown = line.text;
    } else {
      this.lines = [...this.lines.slice(-(MAX_LIVE_LINES - 1)), line];
      if (line.kind === "tool" && line.tool) {
        this.toolPills = [...this.toolPills.slice(-24), { tool: line.tool, label: line.text.slice(0, 120) }];
      }
    }
    this.scheduleFlush();
  }
  snapshot() {
    return {
      schema: "live/2",
      id: this.opts.id,
      kind: this.opts.kind,
      ...this.opts.workItem !== void 0 ? { work_item: this.opts.workItem } : {},
      ...this.opts.chatId !== void 0 ? { chat_id: this.opts.chatId } : {},
      stage: this.stage,
      ...this.attempt !== void 0 ? { attempt: this.attempt } : {},
      ...this.maxAttempts !== void 0 ? { max_attempts: this.maxAttempts } : {},
      spent_usd: Math.round(this.spentUsd * 100) / 100,
      budget_usd: this.opts.budgetUsd,
      updated_at: (/* @__PURE__ */ new Date()).toISOString(),
      ...this.streamingMarkdown ? { streaming_markdown: this.streamingMarkdown } : {},
      ...this.toolPills.length > 0 ? { tool_pills: this.toolPills } : {},
      lines: this.lines,
      ...this.opts.actionsRunId !== void 0 ? { actions_run_id: this.opts.actionsRunId } : {},
      ...this.opts.checkRunId !== void 0 ? { check_run_id: this.opts.checkRunId } : {}
    };
  }
  scheduleFlush() {
    if (this.closed || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = void 0;
      void this.flush();
    }, this.debounceMs);
    this.timer.unref();
  }
  async flush() {
    if (this.closed) return;
    const doc = this.snapshot();
    this.flushing = this.flushing.then(async () => {
      try {
        await this.writeParentlessStatus(doc);
      } catch {
      }
      if (this.opts.checkRunId) {
        try {
          const isSub = this.opts.billingMode === "subscription";
          const costTitle = isSub ? `Included (~$${doc.spent_usd.toFixed(2)} est.)` : `$${doc.spent_usd.toFixed(2)} / $${doc.budget_usd.toFixed(2)}`;
          const summary = capCheckSummary(renderCheckSummary(doc, this.opts.billingMode));
          await this.opts.gh.send("PATCH", `repos/${this.opts.gh.repo}/check-runs/${this.opts.checkRunId}`, {
            output: { title: `${doc.stage} (${costTitle})`, summary }
          });
        } catch {
        }
      }
    });
    await this.flushing;
  }
  async writeParentlessStatus(doc) {
    const base = `repos/${this.opts.gh.repo}`;
    const blob = await this.opts.gh.send("POST", `${base}/git/blobs`, { content: `${JSON.stringify(doc, null, 2)}
`, encoding: "utf-8" });
    const tree = await this.opts.gh.send("POST", `${base}/git/trees`, { tree: [{ path: "status.json", mode: "100644", type: "blob", sha: blob.sha }] });
    const commit = await this.opts.gh.send("POST", `${base}/git/commits`, { message: `live: ${doc.stage}`, tree: tree.sha, parents: [] });
    const shortRef = this.liveRef.replace(/^refs\//, "");
    try {
      await this.opts.gh.send("PATCH", `${base}/git/refs/${shortRef}`, { sha: commit.sha, force: true });
    } catch {
      await this.opts.gh.send("POST", `${base}/git/refs`, { ref: this.liveRef, sha: commit.sha });
    }
  }
  async close() {
    this.closed = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = void 0;
    }
    await this.flushing;
    try {
      await this.opts.gh.send("DELETE", `repos/${this.opts.gh.repo}/git/refs/${this.liveRef.replace(/^refs\//, "")}`);
    } catch {
    }
  }
};
function renderCheckSummary(doc, billingMode) {
  const attemptSuffix = doc.attempt && !doc.stage.includes("Attempt") ? ` (Attempt ${doc.attempt}/${doc.max_attempts ?? 3})` : "";
  const costText = billingMode === "subscription" ? `Included (~$${doc.spent_usd.toFixed(2)} est.)` : `$${doc.spent_usd.toFixed(2)} / $${doc.budget_usd.toFixed(2)}`;
  const parts = [
    `**Stage:** ${doc.stage}${attemptSuffix} \xB7 **Spent:** ${costText}`,
    ""
  ];
  if (doc.streaming_markdown) parts.push(doc.streaming_markdown, "");
  if (doc.lines.length > 0) parts.push("### Recent Activity", ...doc.lines.slice(-20).map((l) => `- \`${l.kind}\` ${l.text}`));
  return parts.join("\n");
}
async function pollInboxEnvelopes(gh) {
  let refs = [];
  try {
    refs = await gh.get(`repos/${gh.repo}/git/matching-refs/factory/inbox`);
  } catch {
    return [];
  }
  const out = [];
  for (const r of refs) {
    try {
      const store = new DataRefStore(gh, r.ref);
      const raw = await store.read("envelope.json");
      if (!raw) continue;
      out.push({ ref: r.ref, envelope: JSON.parse(raw) });
    } catch {
    }
  }
  return out.sort((a, b) => a.envelope.at.localeCompare(b.envelope.at));
}
async function deleteInboxRef(gh, ref) {
  try {
    await gh.send("DELETE", `repos/${gh.repo}/git/refs/${ref.replace(/^refs\//, "")}`);
  } catch {
  }
}
async function reapStaleLiveRefs(gh, opts = {}) {
  const maxAgeMs = opts.maxAgeMs ?? 3 * 60 * 60 * 1e3;
  let refs = [];
  try {
    refs = await gh.get(`repos/${gh.repo}/git/matching-refs/factory/live`);
  } catch {
    return 0;
  }
  let reaped = 0;
  const now = Date.now();
  for (const r of refs) {
    try {
      const raw = await new DataRefStore(gh, r.ref).read("status.json");
      if (!raw) continue;
      const doc = JSON.parse(raw);
      const ts = doc.updated_at ? Date.parse(doc.updated_at) : NaN;
      const remove = opts.workItem !== void 0 ? doc.work_item === opts.workItem : Number.isFinite(ts) && now - ts >= maxAgeMs;
      if (remove) {
        await gh.send("DELETE", `repos/${gh.repo}/git/refs/${r.ref.replace(/^refs\//, "")}`);
        reaped++;
      }
    } catch {
    }
  }
  return reaped;
}

// src/state/store.ts
var import_yaml2 = __toESM(require_dist2(), 1);
import { existsSync as existsSync8, readFileSync as readFileSync7 } from "node:fs";
import { join as join15 } from "node:path";
function emptyState(now = (/* @__PURE__ */ new Date()).toISOString()) {
  return {
    schema: "state/1",
    updated_at: now,
    recent_chats: [],
    open_items: [],
    recent_runs: [],
    merge_queue: [],
    warm_chat: null,
    metrics: { runs_30d: 0, merged_30d: 0, merged_without_edits_30d: 0, total_cost_usd_30d: 0, avg_duration_sec_30d: 0 }
  };
}
function loadFactoryConfig(repoDir) {
  const file = join15(repoDir, ".factory", "definition", "factory.yaml");
  if (!existsSync8(file)) throw new Error(`Missing ${file}.`);
  return assertValid("factory", import_yaml2.default.parse(readFileSync7(file, "utf8")));
}
function loadPolicyConfig(repoDir) {
  const file = join15(repoDir, ".factory", "definition", "policy.yaml");
  if (!existsSync8(file)) throw new Error(`Missing ${file}.`);
  return assertValid("policy", import_yaml2.default.parse(readFileSync7(file, "utf8")));
}
var FactoryStore = class {
  constructor(gh) {
    this.gh = gh;
    this.data = new DataRefStore(gh, DATA_REF);
    this.media = new DataRefStore(gh, MEDIA_REF);
  }
  gh;
  data;
  media;
  async readState() {
    return await this.data.readJson("state.json") ?? emptyState();
  }
  async readBudget(now = /* @__PURE__ */ new Date()) {
    const month = now.toISOString().slice(0, 7);
    const cur = await this.data.readJson("budget.json");
    return cur && cur.month === month ? cur : { month, spent_usd: 0, updated_at: now.toISOString() };
  }
  async recordSpend(deltaUsd, now = /* @__PURE__ */ new Date()) {
    const month = now.toISOString().slice(0, 7);
    return await this.data.updateJson(
      "budget.json",
      (cur) => {
        const base = cur && cur.month === month ? cur.spent_usd : 0;
        const next = { month, spent_usd: Math.round((base + Math.max(0, deltaUsd)) * 100) / 100, updated_at: now.toISOString() };
        return { next, result: next };
      },
      `budget: +$${deltaUsd.toFixed(2)}`
    );
  }
  async readChat(chatId) {
    return await this.data.readJson(`chats/${chatId}.json`);
  }
  async readWorkItem(id) {
    return await this.data.readJson(`items/${id}.json`);
  }
  async readRun(id) {
    return await this.data.readJson(`runs/${id}.json`);
  }
  async saveChat(chat, warmChat) {
    assertValid("chat", chat);
    await this.data.updateAll(async () => {
      const state = await this.data.readJson("state.json") ?? emptyState();
      const lastTurn = chat.turns[chat.turns.length - 1];
      const existingChat = state.recent_chats.find((c) => c.id === chat.id);
      const activeWorkItem = lastTurn?.pipeline_result ? null : lastTurn?.launched_work_item ?? existingChat?.active_work_item ?? null;
      const summary = {
        id: chat.id,
        title: chat.title,
        issue: chat.issue ?? null,
        updated_at: chat.updated_at,
        spent_usd: Math.round(chat.spent_usd * 100) / 100,
        active_work_item: activeWorkItem,
        ...lastTurn?.text ? { last_preview: lastTurn.text.slice(0, 140) } : {}
      };
      const nextState = {
        ...state,
        updated_at: (/* @__PURE__ */ new Date()).toISOString(),
        recent_chats: [summary, ...state.recent_chats.filter((c) => c.id !== chat.id)].slice(0, 50),
        ...warmChat !== void 0 ? { warm_chat: warmChat } : {}
      };
      assertValid("state", nextState);
      return {
        changes: [
          { path: `chats/${chat.id}.json`, content: `${JSON.stringify(chat, null, 2)}
` },
          { path: "state.json", content: `${JSON.stringify(nextState, null, 2)}
` }
        ],
        result: void 0
      };
    }, `chat: update ${chat.id}`);
  }
  async setWarmChat(warmChat) {
    await this.data.updateJson(
      "state.json",
      (cur) => {
        const next = { ...cur ?? emptyState(), updated_at: (/* @__PURE__ */ new Date()).toISOString(), warm_chat: warmChat };
        assertValid("state", next);
        return { next, result: void 0 };
      },
      warmChat ? "chat: warm heartbeat" : "chat: warm parked"
    );
  }
  async saveWorkAndRun(item, run2) {
    assertValid("work-item", item);
    if (run2) assertValid("run", run2);
    await this.data.updateAll(async () => {
      const state = await this.data.readJson("state.json") ?? emptyState();
      const isOpen = item.status !== "merged" && item.status !== "dropped";
      const open_items = [...isOpen ? [item] : [], ...state.open_items.filter((x) => x.id !== item.id)].slice(0, 100);
      let recent_runs = state.recent_runs;
      if (run2) {
        const summary = {
          id: run2.id,
          work_item: run2.work_item,
          pipeline: run2.pipeline,
          title: item.title,
          pr: run2.pr,
          outcome: run2.outcome,
          cost_usd: Math.round(run2.cost_usd * 100) / 100,
          duration_sec: run2.duration_sec,
          started_at: run2.started_at,
          ended_at: run2.ended_at,
          gates: run2.gates,
          ...run2.harness_driver ? { harness_driver: run2.harness_driver } : {},
          ...run2.billing_mode ? { billing_mode: run2.billing_mode } : {}
        };
        recent_runs = [summary, ...state.recent_runs.filter((r) => r.id !== run2.id)].slice(0, 100);
      }
      const cutoff = Date.now() - 30 * 864e5;
      const windowRuns = recent_runs.filter((r) => Date.parse(r.started_at) >= cutoff);
      const totalCost = Math.round(windowRuns.reduce((s, r) => s + r.cost_usd, 0) * 100) / 100;
      const avgDur = windowRuns.length > 0 ? Math.round(windowRuns.reduce((s, r) => s + r.duration_sec, 0) / windowRuns.length) : 0;
      const merged30d = windowRuns.filter((r) => r.outcome === "passed").length;
      const nextState = {
        ...state,
        updated_at: (/* @__PURE__ */ new Date()).toISOString(),
        open_items,
        recent_runs,
        metrics: { runs_30d: windowRuns.length, merged_30d: merged30d, merged_without_edits_30d: merged30d, total_cost_usd_30d: totalCost, avg_duration_sec_30d: avgDur }
      };
      assertValid("state", nextState);
      const changes = [
        { path: `items/${item.id}.json`, content: `${JSON.stringify(item, null, 2)}
` },
        { path: "state.json", content: `${JSON.stringify(nextState, null, 2)}
` }
      ];
      if (run2) changes.push({ path: `runs/${run2.id}.json`, content: `${JSON.stringify(run2, null, 2)}
` });
      return { changes, result: void 0 };
    }, run2 ? `run: ${run2.id} (${run2.outcome})` : `item: ${item.id} (${item.status})`);
  }
  async uploadMediaFiles(files, message) {
    if (files.length === 0) return null;
    return this.media.commitWithRetry(
      async () => files.map((f) => ({ path: f.path, content: f.bytes.toString("base64"), encoding: "base64" })),
      message
    );
  }
};

// src/work/pr-body.ts
var DEFAULT_DASHBOARD_URL = "https://buildsoftwarefactory.com";
function normalizeDashboardUrl(url) {
  const trimmed = (url ?? "").trim().replace(/\/+$/, "");
  return trimmed || DEFAULT_DASHBOARD_URL;
}
function buildMediaInlineUrl(repo, mediaCommitSha, mediaPath) {
  const encodedPath = mediaPath.split("/").map((seg) => encodeURIComponent(seg)).join("/");
  return `https://github.com/${repo}/blob/${mediaCommitSha}/${encodedPath}?raw=true`;
}
function buildDashboardRunUrl(dashboardUrl, runId, artifactName) {
  const base = `${normalizeDashboardUrl(dashboardUrl)}/runs/?id=${encodeURIComponent(runId)}`;
  return artifactName ? `${base}&artifact=${encodeURIComponent(artifactName)}` : base;
}
function buildDashboardChatUrl(dashboardUrl, chatId) {
  return `${normalizeDashboardUrl(dashboardUrl)}/chat/?id=${encodeURIComponent(chatId)}`;
}
function formatDuration(sec) {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem === 0 ? `${m}m` : `${m}m ${rem}s`;
}
function formatPipelineLabel(pipeline) {
  switch (pipeline) {
    case "product_work":
      return "Product work";
    case "hardening":
      return "Hardening";
    case "gardening":
      return "Gardening";
    case "definition":
      return "Factory definition";
    case "conflict":
      return "Merge conflict resolution";
  }
}
function formatGateCell(verdict, role, gates) {
  if (verdict === "pass") {
    return { status: "Passed", note: role === "verifier" ? "Independent blind verification passed" : "All matching checks passed" };
  }
  if (verdict === "fail") {
    return { status: "Failed", note: role === "verifier" ? "Verifier found an issue on the built artifact" : "Check reported a failure" };
  }
  if (verdict === "blocked") {
    return { status: "Blocked", note: "Needs owner setup or external action" };
  }
  if (verdict === "skip") {
    if (role === "formal" && gates.static !== "pass") {
      return { status: "Not reached", note: "Stopped at static checks" };
    }
    if (role === "prose" && (gates.static !== "pass" || gates.formal === "fail" || gates.formal === "blocked")) {
      return { status: "Not reached", note: "Stopped at an earlier check" };
    }
    if (role === "verifier" && (gates.static !== "pass" || gates.formal === "fail" || gates.prose === "fail")) {
      return { status: "Not reached", note: "Stopped before blind verification" };
    }
    return { status: "Skipped", note: "No matching rules or files" };
  }
  return { status: "Skipped", note: "Not yet run" };
}
function renderTopBanner(input) {
  const metaParts = [
    formatPipelineLabel(input.pipeline),
    `${Math.max(1, input.attempts.length)} ${input.attempts.length === 1 ? "attempt" : "attempts"}`,
    formatDuration(input.durationSec)
  ];
  if (input.diffStat && input.diffStat.filesChanged > 0) {
    const f = input.diffStat.filesChanged;
    metaParts.push(`${f} ${f === 1 ? "file" : "files"} (\`+${input.diffStat.insertions}\` / \`-${input.diffStat.deletions}\`)`);
  }
  const metaLine = metaParts.join(" \xB7 ");
  if (input.outcome === "passed") {
    return [
      "> [!TIP]",
      `> **Ready for review** \u2014 ${metaLine}`
    ].join("\n");
  }
  if (input.outcome === "blocked") {
    const lines2 = [
      "> [!WARNING]",
      `> **Action needed before this can pass** \u2014 ${metaLine}`
    ];
    const reason2 = (input.blockedReason ?? "").trim();
    if (reason2) {
      lines2.push(">", ...reason2.split(/\r?\n/).map((l) => `> ${l}`.trimEnd()));
    }
    return lines2.join("\n");
  }
  const lines = [
    "> [!CAUTION]",
    `> **Needs your guidance** \u2014 ${metaLine}`
  ];
  const reason = (input.blockedReason ?? "").trim();
  if (reason) {
    lines.push(">", ...reason.split(/\r?\n/).map((l) => `> ${l}`.trimEnd()));
  }
  return lines.join("\n");
}
function renderFallbackBrief(input) {
  const lastAttempt = input.attempts[input.attempts.length - 1];
  const sections = [];
  const summary = (lastAttempt?.builder_report ?? "").trim();
  if (summary) {
    sections.push("### Summary", "", summary);
  } else {
    sections.push("### Summary", "", "See the changed files for details.");
  }
  const visualMedia = (input.media ?? []).filter(
    (m) => m.kind === "image" || m.kind === "svg"
  );
  if (visualMedia.length > 0 && input.mediaCommitSha) {
    const topVisuals = visualMedia.slice(0, 4);
    sections.push("", "### Verification Proof", "");
    for (const m of topVisuals) {
      const url = buildMediaInlineUrl(input.repo, input.mediaCommitSha, m.path);
      const label = m.caption?.trim() || m.name;
      sections.push(`![${label}](${url})`);
    }
  }
  const jsxMedia = (input.media ?? []).filter((m) => m.kind === "jsx");
  if (jsxMedia.length > 0) {
    const dash = normalizeDashboardUrl(input.dashboardUrl);
    sections.push("", "### Interactive Visualizations", "");
    for (const m of jsxMedia) {
      const url = buildDashboardRunUrl(dash, input.runId, m.name);
      const label = m.caption?.trim() || m.name.replace(/\.jsx$/i, "");
      sections.push(`- [${label} \u2014 Open interactive view in Dashboard](${url})`);
    }
  }
  const verifierNotes = (lastAttempt?.verifier_breakdown ?? "").trim();
  if (verifierNotes && input.outcome !== "blocked") {
    sections.push("", "### Independent Verification", "", verifierNotes);
  }
  return sections.join("\n");
}
function renderFooter(input) {
  const dash = normalizeDashboardUrl(input.dashboardUrl);
  const runUrl = buildDashboardRunUrl(dash, input.runId);
  const staticRow = formatGateCell(input.gates.static, "static", input.gates);
  const formalRow = formatGateCell(input.gates.formal, "formal", input.gates);
  const proseRow = formatGateCell(input.gates.prose, "prose", input.gates);
  const verifierRow = formatGateCell(input.gates.verifier, "verifier", input.gates);
  const lines = [
    "---",
    "",
    "### Checks & Verification",
    "",
    "| Check | Status | Notes |",
    "| :--- | :--- | :--- |",
    `| Static guardrails & tests | **${staticRow.status}** | ${staticRow.note} |`,
    `| Formal guardrails | **${formalRow.status}** | ${formalRow.note} |`,
    `| Prose guardrails | **${proseRow.status}** | ${proseRow.note} |`,
    `| Independent blind verifier | **${verifierRow.status}** | ${verifierRow.note} |`
  ];
  const links = [
    `[Full Run, Attempt History & Proof Media](${runUrl})`
  ];
  const jsxMedia = (input.media ?? []).filter((m) => m.kind === "jsx");
  for (const m of jsxMedia.slice(0, 3)) {
    const label = m.caption?.trim() || m.name.replace(/\.(jsx|tsx)$/i, "");
    links.push(`[Interactive: ${label}](${buildDashboardRunUrl(dash, input.runId, m.name)})`);
  }
  if (input.chatId) {
    links.push(`[Chief of Staff Thread](${buildDashboardChatUrl(dash, input.chatId)})`);
  }
  if (input.actionsRunId) {
    links.push(`[GitHub Actions Log](https://github.com/${input.repo}/actions/runs/${input.actionsRunId})`);
  }
  lines.push("", `**Details:** ${links.join(" \xB7 ")}`);
  if (input.issue) {
    lines.push("", `Closes #${input.issue}`);
  }
  return lines.join("\n");
}
function renderPrBody(input) {
  const banner = renderTopBanner(input);
  const middle = (input.presenterMarkdown ?? "").trim() || renderFallbackBrief(input);
  const footer = renderFooter(input);
  return [banner, "", middle, "", footer].join("\n");
}
function renderDefinitionEditPrBody(input) {
  const dash = normalizeDashboardUrl(input.dashboardUrl);
  const statusLine = input.autoMerged ? `> **Applied automatically** \u2014 Factory definition edit requested by **${input.actor}**` : `> **Ready for review** \u2014 Factory definition edit requested by **${input.actor}**`;
  const rows = input.edits.map((e) => {
    const status = e.previous_content === void 0 ? "Added" : "Updated";
    const lines = e.content.split(/\r?\n/).length;
    return `| \`${e.path}\` | ${status} | ${lines} lines |`;
  });
  const links = [];
  if (input.chatId) {
    links.push(`[Chief of Staff Thread](${buildDashboardChatUrl(dash, input.chatId)})`);
  }
  links.push(`[Factory Settings](${dash}/factory/)`);
  return [
    "> [!TIP]",
    statusLine,
    "",
    input.summary.trim(),
    "",
    "| File | Change | Size |",
    "| :--- | :--- | :--- |",
    ...rows,
    "",
    "---",
    "",
    `**Details:** ${links.join(" \xB7 ")}`
  ].join("\n");
}

// src/work/pr-presenter.ts
import { existsSync as existsSync9, readFileSync as readFileSync8 } from "node:fs";
import { join as join16 } from "node:path";
var GENERIC_SCHEDULED_TITLE_RE = /^scheduled\s+(hardening|gardening|codebase|maintenance|guardrail)/i;
function isGenericScheduledTitle(title) {
  return GENERIC_SCHEDULED_TITLE_RE.test(title.trim());
}
function loadPrPresenterPrompt(repoDir) {
  for (const p of [
    join16(repoDir, ".factory", "prompts", "pr-presenter.md"),
    join16(repoDir, "templates", "prompts", "pr-presenter.md")
  ]) {
    if (existsSync9(p)) return readFileSync8(p, "utf8").trim();
  }
  return [
    "You are the Software Factory PR Presenter.",
    "Write a concise, scannable, visually pleasing GitHub PR body in plain English from the provided XML context.",
    "Choose whatever structure fits the change; never force repo-specific templates or narrate internal retry attempts.",
    "Ground every claim in the provided inputs. Do not repeat the top status banner or bottom Checks/Links footer."
  ].join("\n");
}
function escapeXml(value) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
function truncate(text, maxChars) {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars)}
... [truncated]`;
}
function buildPresenterUserMessage(input) {
  const dash = normalizeDashboardUrl(input.dashboardUrl);
  const genericTitle = isGenericScheduledTitle(input.title);
  const lines = [
    `<run_meta pipeline="${input.pipeline}" mode="${input.mode}" outcome="${input.outcome}" attempts="${input.attempts.length}" updating_existing_pr="${input.updatingExistingPr}" generic_scheduled_title="${genericTitle}">`,
    `Current PR Title: ${escapeXml(input.title)}`,
    ...input.diffStat ? [`Diff Scope: ${input.diffStat.filesChanged} files (+${input.diffStat.insertions} / -${input.diffStat.deletions})`] : [],
    "</run_meta>",
    "",
    "<spec>",
    escapeXml(truncate(input.specMarkdown, 4e3)),
    "</spec>",
    "",
    "<diff_summary>",
    escapeXml(truncate(input.diffStatText, 3e3)),
    "",
    escapeXml(truncate(input.diffExcerpt, 1e4)),
    "</diff_summary>",
    "",
    "<gate_results>",
    `static: ${input.gates.static}`,
    `formal: ${input.gates.formal}`,
    `prose: ${input.gates.prose}`,
    `verifier: ${input.gates.verifier}`,
    "</gate_results>",
    "",
    "<builder_notes>"
  ];
  for (const a of input.attempts) {
    lines.push(`[Attempt ${a.attempt}${a.candidate ? ` candidate ${a.candidate}` : ""}] ${escapeXml(truncate(a.builder_report, 1800))}`);
  }
  lines.push("</builder_notes>", "", "<verifier_observations>");
  for (const a of input.attempts) {
    if (a.verifier_breakdown.trim()) {
      lines.push(`[Attempt ${a.attempt} verdict=${a.verifier_verdict}] ${escapeXml(truncate(a.verifier_breakdown, 1800))}`);
    }
  }
  lines.push("</verifier_observations>");
  if (input.blockedReason?.trim()) {
    lines.push("", "<owner_blocker>", escapeXml(truncate(input.blockedReason, 2e3)), "</owner_blocker>");
  }
  lines.push("", "<proof_artifacts>");
  if (input.artifacts.length === 0) {
    lines.push("None uploaded.");
  } else {
    for (const item of input.artifacts) {
      const m = item.media;
      const inlineUrl = input.mediaCommitSha && (m.kind === "image" || m.kind === "svg") ? buildMediaInlineUrl(input.repo, input.mediaCommitSha, m.path) : "";
      const dashboardLink = buildDashboardRunUrl(dash, input.runId, m.name);
      lines.push(
        `<artifact name="${escapeXml(m.name)}" kind="${m.kind}" role="${m.role}"${inlineUrl ? ` inline_url="${escapeXml(inlineUrl)}"` : ""} dashboard_url="${escapeXml(dashboardLink)}">`
      );
      if (item.textExcerpt?.trim()) {
        lines.push(escapeXml(truncate(item.textExcerpt, 1200)));
      }
      lines.push("</artifact>");
    }
  }
  lines.push("</proof_artifacts>");
  return lines.join("\n");
}
function slugify(label, fallbackIndex) {
  const cleaned = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
  return cleaned || `visual-${fallbackIndex}`;
}
function stripLeadingDuplicateBanner(md) {
  return md.replace(/^\s*>\s*\[!(?:TIP|WARNING|CAUTION|IMPORTANT|NOTE)\][\s\S]*?(?:\r?\n\r?\n|$)/i, "").trim();
}
function parsePresenterResponse(rawText, opts) {
  let text = rawText.trim();
  if (!text) return null;
  let suggestedTitle = null;
  let revisionNote = null;
  const metaMatch = /<pr_meta>\s*([\s\S]*?)\s*<\/pr_meta>/i.exec(text);
  if (metaMatch) {
    text = `${text.slice(0, metaMatch.index)}${text.slice(metaMatch.index + metaMatch[0].length)}`.trim();
    try {
      const parsed = JSON.parse(metaMatch[1] ?? "{}");
      if (opts.allowTitleOverride && typeof parsed.suggested_title === "string") {
        const cleanTitle = parsed.suggested_title.trim().replace(/\s+/g, " ").slice(0, 80);
        if (cleanTitle.length >= 6) suggestedTitle = cleanTitle;
      }
      if (opts.updatingExistingPr && typeof parsed.revision_note === "string") {
        const cleanNote = parsed.revision_note.trim();
        if (cleanNote.length > 0) revisionNote = cleanNote;
      }
    } catch {
    }
  }
  const generatedJsx = [];
  const generatedMedia = [];
  const jsxFenceRe = /```(?:jsx-artifact|tsx-artifact)([^\r\n]*)\r?\n([\s\S]*?)```/g;
  let idx = 0;
  const knownSecretValues = Object.values(opts.sandboxSecrets ?? {});
  text = text.replace(jsxFenceRe, (_match, rawAttrs, rawCode) => {
    idx += 1;
    const code = rawCode.trim();
    if (!code) return "";
    const secretHits = scanDiffForSecrets(code, knownSecretValues);
    if (secretHits.length > 0) return "";
    const titleMatch = /title\s*=\s*"([^"]+)"/i.exec(rawAttrs ?? "");
    const title = titleMatch?.[1]?.trim() || `Interactive Visualization ${idx}`;
    const slug = slugify(title, idx);
    const filename = `presenter-${slug}.jsx`;
    const path2 = `runs/${opts.runId}/media/${filename}`;
    generatedJsx.push({ slug, title, filename, path: path2, code });
    generatedMedia.push({ name: filename, kind: "jsx", path: path2, role: "presenter", caption: title });
    const url = buildDashboardRunUrl(opts.dashboardUrl, opts.runId, filename);
    return `> **Interactive Visualization:** [${title} \u2014 Open in Dashboard \u2192](${url})`;
  });
  text = stripLeadingDuplicateBanner(text);
  if (!text) return null;
  const mdSecrets = scanDiffForSecrets(text, knownSecretValues);
  if (mdSecrets.length > 0) return null;
  if (revisionNote && scanDiffForSecrets(revisionNote, knownSecretValues).length > 0) {
    revisionNote = null;
  }
  return {
    markdown: text,
    suggestedTitle,
    revisionNote,
    generatedJsx,
    generatedMedia
  };
}
async function runPrPresenter(input) {
  const useHarness = Boolean(input.harness && hasHarnessAuth(input.harness));
  const rawApiKey = input.apiKey?.trim() ?? "";
  if (!useHarness && !rawApiKey) return null;
  const systemPrompt = loadPrPresenterPrompt(input.repoDir);
  const userMessage = buildPresenterUserMessage(input);
  try {
    let rawText = "";
    if (useHarness && input.harness) {
      rawText = await runOneShotText(input.harness, {
        systemPrompt,
        userPrompt: userMessage,
        model: input.model,
        maxTokens: 2048,
        timeoutMs: input.timeoutMs ?? 45e3,
        cwd: input.repoDir,
        ...input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}
      });
    } else {
      const fetchFn = input.fetchImpl ?? fetch;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? 45e3);
      try {
        const res = await fetchFn("https://api.anthropic.com/v1/messages", {
          method: "POST",
          signal: controller.signal,
          headers: {
            "content-type": "application/json",
            "x-api-key": rawApiKey,
            "anthropic-version": "2023-06-01"
          },
          body: JSON.stringify({
            model: input.model,
            max_tokens: 2048,
            system: systemPrompt,
            messages: [{ role: "user", content: userMessage }]
          })
        });
        if (!res.ok) return null;
        const data = await res.json();
        rawText = (data.content ?? []).filter((c) => c.type === "text" && typeof c.text === "string").map((c) => c.text ?? "").join("\n").trim();
      } finally {
        clearTimeout(timer);
      }
    }
    return parsePresenterResponse(rawText, {
      runId: input.runId,
      dashboardUrl: normalizeDashboardUrl(input.dashboardUrl),
      allowTitleOverride: isGenericScheduledTitle(input.title),
      updatingExistingPr: input.updatingExistingPr,
      sandboxSecrets: input.sandboxSecrets
    });
  } catch {
    return null;
  }
}

// src/work/tournament.ts
function gateScore(g) {
  const score = (v) => v === "pass" ? 2 : v === "skip" ? 1 : 0;
  return score(g.static) + score(g.formal) + score(g.prose);
}
function selectTournamentOutcome(candA, candB) {
  if (candA.deterministicPassed && !candB.deterministicPassed) {
    return {
      mode: "single_winner",
      selected: candA,
      other: candB,
      reason: "Candidate A passed all deterministic gates while Candidate B failed."
    };
  }
  if (candB.deterministicPassed && !candA.deterministicPassed) {
    return {
      mode: "single_winner",
      selected: candB,
      other: candA,
      reason: "Candidate B passed all deterministic gates while Candidate A failed."
    };
  }
  if (candA.deterministicPassed && candB.deterministicPassed) {
    return {
      mode: "judge_both",
      selected: candA,
      other: candB,
      reason: "Both Candidate A and Candidate B passed deterministic gates; Blind Verifier will compare and pick the winner."
    };
  }
  const aWinsTie = gateScore(candA.gates) >= gateScore(candB.gates);
  return {
    mode: "both_failed",
    selected: aWinsTie ? candA : candB,
    other: aWinsTie ? candB : candA,
    reason: "Both candidates failed deterministic gates; carrying forward the stronger candidate's feedback to the next attempt."
  };
}
function buildTournamentVerifierSection(candA, candB) {
  return [
    "## Tournament Mode \u2014 Compare Candidate A vs Candidate B",
    "Two independent builders solved this spec and both passed all deterministic gates.",
    `Your current checkout is **Candidate A** (\`${candA.worktreeDir}\`). **Candidate B** is checked out at \`${candB.worktreeDir}\`.`,
    'Inspect and verify both solutions against the spec, then include `"winner": "A"` or `"winner": "B"` in `$BSF_OUT_DIR/result.json` explaining why the winning candidate is cleaner, safer, or more complete.',
    "",
    "### Candidate A Diff Summary",
    "```",
    candA.diffStat || "(no diff stat)",
    "```",
    "```diff",
    candA.diffExcerpt.slice(0, 6e3),
    "```",
    "",
    "### Candidate B Diff Summary",
    "```",
    candB.diffStat || "(no diff stat)",
    "```",
    "```diff",
    candB.diffExcerpt.slice(0, 6e3),
    "```"
  ].join("\n");
}

// src/work/work-loop.ts
function gitOut(cwd, args) {
  return execFileSync4("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 }).trim();
}
function classifyMediaKind(filename) {
  const ext2 = extname(filename).toLowerCase();
  if (ext2 === ".mp4" || ext2 === ".webm" || ext2 === ".mov") return "video";
  if (ext2 === ".svg") return "svg";
  if (ext2 === ".png" || ext2 === ".jpg" || ext2 === ".jpeg" || ext2 === ".webp" || ext2 === ".gif") return "image";
  if (ext2 === ".json") return "json";
  if (ext2 === ".cast") return "cast";
  if (ext2 === ".jsx" || ext2 === ".tsx") return "jsx";
  return "text";
}
function isTextMediaKind(kind) {
  return kind === "text" || kind === "json" || kind === "svg" || kind === "cast" || kind === "jsx";
}
function collectMediaFiles(outDir, role, runId, attempt, sandboxSecrets) {
  const mediaDir = join17(outDir, "media");
  if (!existsSync10(mediaDir)) return { records: [], uploads: [] };
  const records = [];
  const uploads = [];
  for (const name of readdirSync3(mediaDir).sort()) {
    const full = join17(mediaDir, name);
    if (!statSync(full).isFile()) continue;
    const kind = classifyMediaKind(name);
    const bytes = readFileSync9(full);
    if (isTextMediaKind(kind)) {
      const hits = scanDiffForSecrets(bytes.toString("utf8"), Object.values(sandboxSecrets ?? {}));
      if (hits.length > 0) continue;
    }
    const path2 = `runs/${runId}/media/attempt-${attempt}-${role}-${name}`;
    records.push({ name, kind, path: path2, role });
    uploads.push({ path: path2, bytes });
  }
  return { records, uploads };
}
function parseShortStat(shortstat) {
  const filesMatch = /(\d+)\s+files?\s+changed/.exec(shortstat);
  if (!filesMatch) return null;
  const insMatch = /(\d+)\s+insertions?\(\+\)/.exec(shortstat);
  const delMatch = /(\d+)\s+deletions?\(-\)/.exec(shortstat);
  return {
    filesChanged: Number(filesMatch[1] ?? 0),
    insertions: Number(insMatch?.[1] ?? 0),
    deletions: Number(delMatch?.[1] ?? 0),
    summaryLine: shortstat.trim()
  };
}
function loadPromptTemplate(repoDir, name) {
  for (const p of [join17(repoDir, ".factory", "prompts", name), join17(repoDir, "templates", "prompts", name)]) {
    if (existsSync10(p)) return readFileSync9(p, "utf8").trim();
  }
  return name === "builder.md" ? 'Complete the task cleanly, verify it yourself, and write $BSF_OUT_DIR/result.json as {"complete":true|false,"report":"..."}.' : 'Independently verify the built artifact from the spec and write $BSF_OUT_DIR/result.json as {"verdict":"pass"|"fail"|"blocked","breakdown":"..."}.';
}
function findClaudeSessionFile(homeDir, sessionId) {
  const projectsDir = join17(homeDir, ".claude", "projects");
  if (!existsSync10(projectsDir)) return null;
  for (const sub of readdirSync3(projectsDir)) {
    const candidate = join17(projectsDir, sub, `${sessionId}.jsonl`);
    if (existsSync10(candidate)) return candidate;
  }
  return null;
}
async function runWorkSupervisor(opts) {
  const startedAt = /* @__PURE__ */ new Date();
  const runId = `run_${ulid()}`;
  const store = new FactoryStore(opts.gh);
  const config = loadFactoryConfig(opts.repoDir);
  const policy = loadPolicyConfig(opts.repoDir);
  const recipe = loadSandboxRecipe(opts.repoDir);
  const guardrails = loadGuardrails(opts.repoDir);
  const sandboxSecrets = parseSandboxSecretsEnv(opts.sandboxEnvRaw ?? process.env["FACTORY_SANDBOX_ENV"]);
  const item = await store.readWorkItem(opts.workItemId);
  if (!item) throw new Error(`Work item ${opts.workItemId} not found on refs/factory/data.`);
  const mode = opts.mode ?? (item.candidates === 2 ? "tournament" : "standard");
  const budget = await store.readBudget(startedAt);
  const allowanceUsd = budgetAllowance({
    monthlyCapUsd: config.budget.monthly_usd,
    monthlySpentUsd: budget.spent_usd,
    perItemCapUsd: config.budget.per_item_usd,
    itemSpentUsd: item.spent_usd,
    hardStopPct: config.budget.product_work_hard_stop_pct,
    pipeline: item.pipeline
  });
  if (allowanceUsd <= 0.05) {
    throw new Error(`Budget cap reached ($${budget.spent_usd.toFixed(2)} / $${config.budget.monthly_usd.toFixed(2)}).`);
  }
  const baseBranch = gitOut(opts.repoDir, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const baseSha = gitOut(opts.repoDir, ["rev-parse", "HEAD"]);
  const workBranch = item.branch ?? `factory/${item.pipeline}/${item.id.slice(3, 13).toLowerCase()}`;
  let checkRunId = null;
  try {
    const cr = await opts.gh.send("POST", `repos/${opts.gh.repo}/check-runs`, {
      name: "factory/live",
      head_sha: baseSha,
      status: "in_progress",
      started_at: startedAt.toISOString(),
      output: { title: "Booting sandbox\u2026", summary: `Starting ${item.title} (${runId})` }
    });
    checkRunId = cr.id;
  } catch {
  }
  const harness = resolveHarness(config, process.env, opts.anthropicApiKey);
  const live = new LivePublisher({
    gh: opts.gh,
    id: runId,
    kind: "work",
    workItem: item.id,
    budgetUsd: allowanceUsd,
    checkRunId,
    actionsRunId: opts.actionsRunId ?? null,
    billingMode: harness.billingMode
  });
  const scratchRoot = join17(tmpdir7(), `bsf-run-${runId}`);
  const builderHome = join17(scratchRoot, "builder-home");
  const verifierHome = join17(scratchRoot, "verifier-home");
  const canonicalWorkspace = process.platform === "linux" ? opts.repoDir : ensureCanonicalWorkspaceLink(opts.repoDir, join17(scratchRoot, "bsf-workspace"));
  mkdirSync8(builderHome, { recursive: true });
  mkdirSync8(verifierHome, { recursive: true });
  const supervisor = new SandboxSupervisor(opts.repoDir, recipe, sandboxSecrets);
  const forbiddenSecrets = [harness.authSecret, ...supervisor.secrets].filter(Boolean);
  const omitThinking = Boolean(opts.repoIsPublic && config.data.sessions !== "always");
  const mediaUploads = [];
  const attempts = [];
  let totalSpent = 0;
  let builderSessionId = mode === "pr-revision" ? item.builder_session_id ?? null : null;
  let finalOutcome = "failed";
  let lastGates = { static: "skip", formal: "skip", prose: "skip", verifier: "skip" };
  let blockedReason = null;
  let cancelled = false;
  const abortController = new AbortController();
  const onSignal = () => {
    if (cancelled) return;
    cancelled = true;
    abortController.abort();
    void supervisor.stopAll();
  };
  process.on("SIGTERM", onSignal);
  process.on("SIGINT", onSignal);
  const postChatSummary = async (endedAt, runDoc, cardOutcome, prNumber, summaryText, replyText, proofMedia) => {
    if (!item.chat_id) return;
    try {
      const chat = await store.readChat(item.chat_id);
      if (!chat) return;
      const resultTurn = {
        id: `t_${ulid()}`,
        role: "assistant",
        actor: "factory-pipeline",
        at: endedAt.toISOString(),
        text: replyText,
        pipeline_result: {
          work_item_id: item.id,
          run_id: runId,
          pipeline: item.pipeline,
          title: item.title,
          outcome: cardOutcome,
          pr: prNumber,
          gates: lastGates,
          cost_usd: runDoc.cost_usd,
          duration_sec: runDoc.duration_sec,
          summary: summaryText.slice(0, 1200),
          ...proofMedia.length > 0 ? { media: proofMedia } : {}
        }
      };
      await store.saveChat({
        ...chat,
        updated_at: endedAt.toISOString(),
        turns: [...chat.turns, resultTurn]
      });
    } catch {
    }
  };
  try {
    await store.saveWorkAndRun({
      ...item,
      status: "running",
      branch: workBranch,
      updated_at: startedAt.toISOString()
    });
    void reapStaleLiveRefs(opts.gh).catch(() => 0);
    if (!hasHarnessAuth(harness)) {
      blockedReason = `No credentials found for the ${harness.driver} harness. Run \`./.factory/bin/bsf connect\` or set \`FACTORY_HARNESS_AUTH\` in repository secrets.`;
      finalOutcome = "blocked";
    } else {
      live.setStage("Booting sandbox\u2026");
      await live.flush();
      try {
        gitOut(opts.repoDir, ["checkout", "-B", workBranch]);
      } catch {
      }
      await supervisor.runSetup();
      await supervisor.startServices();
      await supervisor.startDaemons(opts.repoDir);
    }
    if (mode === "pr-revision" && builderSessionId && item.latest_session_run_id) {
      const rawB64 = await store.media.read(`runs/${item.latest_session_run_id}/sessions/builder-session.jsonl.gz`).catch(() => null);
      if (rawB64) {
        try {
          const restored = unsealSessionBlob(Buffer.from(rawB64, "base64"), opts.appPrivateKey);
          const sessDir = join17(builderHome, ".claude", "projects", canonicalWorkspace.replace(/[^a-zA-Z0-9-]/g, "-"));
          mkdirSync8(sessDir, { recursive: true });
          writeFileSync10(join17(sessDir, `${builderSessionId}.jsonl`), restored);
        } catch {
          builderSessionId = null;
        }
      }
    }
    const maxAttempts = config.limits.max_attempts;
    let feedbackForNextAttempt = opts.reviewFeedback ?? "";
    if (mode === "pr-revision" && !feedbackForNextAttempt) {
      const storedFb = await store.data.readJson(`feedback/${item.id}.json`).catch(() => null);
      if (storedFb?.feedback) feedbackForNextAttempt = storedFb.feedback;
    }
    let lastCleanSha = baseSha;
    let winnerCandidate = null;
    let autoMerged = false;
    for (let attempt = 1; attempt <= maxAttempts && finalOutcome !== "blocked" && !cancelled; attempt++) {
      const attemptStart = Date.now();
      if (mode === "tournament" && attempt === 1) {
        live.setStage("Tournament Builders A & B (Attempt 1)", attempt, maxAttempts);
        await live.flush();
        const createdWorktrees = [];
        const runOneCandidate = async (candidate) => {
          const wtDir = join17(scratchRoot, `tournament-${candidate}`);
          const cHome = join17(scratchRoot, `tournament-home-${candidate}`);
          const cOut = join17(scratchRoot, `attempt-1-builder-${candidate}-out`);
          gitOut(opts.repoDir, ["worktree", "add", "--detach", wtDir, baseSha]);
          createdWorktrees.push(wtDir);
          const cEnvSheet = supervisor.renderEnvCheatSheet(wtDir, cOut);
          const cPrompt = `${item.spec_markdown}

${cEnvSheet}`;
          const bOut = await runHarnessSession(harness, {
            role: "builder",
            model: config.models.builder,
            prompt: cPrompt,
            systemPrompt: loadPromptTemplate(opts.repoDir, "builder.md"),
            workspaceDir: wtDir,
            homeDir: cHome,
            outDir: cOut,
            budgetUsd: Math.max(0.05, (allowanceUsd - totalSpent) / 2),
            omitThinking,
            timeoutMs: config.limits.step_time_budget_sec * 1e3,
            forbiddenSecrets,
            signal: abortController.signal,
            onLiveEvent: (ev, s) => live.pushLine({ ...ev, text: `[${candidate}] ${ev.text}` }, totalSpent + s)
          });
          const bRes = readBuilderResult(cOut, bOut.finalText);
          const bMedia = collectMediaFiles(cOut, "builder", runId, 1, sandboxSecrets);
          const trajPath = `runs/${runId}/trajectories/builder-${candidate.toLowerCase()}-attempt-1.jsonl.gz`;
          const status = gitOut(wtDir, ["status", "--porcelain"]);
          if (status) {
            gitOut(wtDir, ["add", "-A"]);
            gitOut(wtDir, ["-c", "user.name=Software Factory", "-c", "user.email=factory@users.noreply.github.com", "commit", "-m", `factory(${item.pipeline}): ${item.title} [candidate ${candidate}]`]);
          }
          const cSha = gitOut(wtDir, ["rev-parse", "HEAD"]);
          const cChanged = gitOut(wtDir, ["diff", "--name-only", `${baseSha}..${cSha}`]).split(/\r?\n/).filter(Boolean);
          const cDiffStat = gitOut(wtDir, ["diff", "--stat", `${baseSha}..${cSha}`]);
          const cDiff = gitOut(wtDir, ["diff", `${baseSha}..${cSha}`]);
          const pol = checkDiffPolicy(cChanged, item.pipeline, policy);
          const sec = scanDiffForSecrets(cDiff, forbiddenSecrets);
          if (!pol.ok || sec.length > 0) {
            return {
              outcome: {
                candidate,
                sha: cSha,
                worktreeDir: wtDir,
                changedFiles: cChanged,
                diffStat: cDiffStat,
                diffExcerpt: cDiff,
                deterministicPassed: false,
                gates: { static: "fail", formal: "skip", prose: "skip", verifier: "skip" },
                failureSummary: [...pol.violations, ...sec].join("\n"),
                builderReport: bRes.report,
                builderComplete: bRes.complete,
                spentUsd: bOut.spentUsd,
                trajectoryPath: trajPath,
                sessionId: bOut.sessionId
              },
              trajGz: bOut.trajectoryGz,
              media: bMedia,
              deliveredSteers: bOut.deliveredSteers
            };
          }
          const cChecks = await supervisor.runChecks(wtDir);
          const cStatic = await runStaticGuardrails(wtDir, cChanged, guardrails, supervisor.sandboxEnv, supervisor.secrets);
          const cStaticOk = cChecks.ok && cStatic.ok;
          const cFormal = cStaticOk ? await runFormalGuardrails(wtDir, cChanged, guardrails, supervisor.sandboxEnv, supervisor.secrets) : { ok: false, ran: 0, failures: [] };
          const cProse = cStaticOk && cFormal.ok ? await runProseGuardrails({ repoDir: wtDir, changedFiles: cChanged, list: guardrails, harness, model: config.models.prose }) : { ok: false, ran: 0, failures: [] };
          const detOk = cStaticOk && cFormal.ok && cProse.ok;
          const fails = [];
          for (const r of cChecks.results.filter((x) => x.result.code !== 0)) fails.push(`Check \`${r.check.name}\` failed:
${(r.result.stderr || r.result.stdout).slice(0, 1e3)}`);
          for (const f of [...cStatic.failures, ...cFormal.failures, ...cProse.failures]) fails.push(`Guardrail \`${f.id}\`: ${f.detail}`);
          return {
            outcome: {
              candidate,
              sha: cSha,
              worktreeDir: wtDir,
              changedFiles: cChanged,
              diffStat: cDiffStat,
              diffExcerpt: cDiff,
              deterministicPassed: detOk,
              gates: { static: cStaticOk ? "pass" : "fail", formal: cFormal.ran === 0 ? "skip" : cFormal.ok ? "pass" : "fail", prose: cProse.ran === 0 ? "skip" : cProse.ok ? "pass" : "fail", verifier: "skip" },
              failureSummary: fails.join("\n\n"),
              builderReport: bRes.report,
              builderComplete: bRes.complete,
              spentUsd: bOut.spentUsd,
              trajectoryPath: trajPath,
              sessionId: bOut.sessionId
            },
            trajGz: bOut.trajectoryGz,
            media: bMedia,
            deliveredSteers: bOut.deliveredSteers
          };
        };
        try {
          const [settledA, settledB] = await Promise.allSettled([runOneCandidate("A"), runOneCandidate("B")]);
          if (settledA.status === "rejected") throw settledA.reason;
          if (settledB.status === "rejected") throw settledB.reason;
          const resA = settledA.value;
          const resB = settledB.value;
          totalSpent += resA.outcome.spentUsd + resB.outcome.spentUsd;
          mediaUploads.push({ path: resA.outcome.trajectoryPath, bytes: resA.trajGz });
          mediaUploads.push({ path: resB.outcome.trajectoryPath, bytes: resB.trajGz });
          mediaUploads.push(...resA.media.uploads, ...resB.media.uploads);
          const sel = selectTournamentOutcome(resA.outcome, resB.outcome);
          if (sel.mode === "both_failed") {
            feedbackForNextAttempt = sel.selected.failureSummary;
            lastGates = sel.selected.gates;
            attempts.push({
              attempt: 1,
              candidate: sel.selected.candidate,
              builder_report: sel.selected.builderReport,
              builder_complete: sel.selected.builderComplete,
              gates: lastGates,
              verifier_verdict: "skip",
              verifier_breakdown: `${sel.reason}

${sel.selected.failureSummary}`,
              media: [...resA.media.records, ...resB.media.records],
              trajectories: { builder: resA.outcome.trajectoryPath, builder_b: resB.outcome.trajectoryPath },
              cost_usd: Math.round((resA.outcome.spentUsd + resB.outcome.spentUsd) * 100) / 100,
              duration_sec: Math.round((Date.now() - attemptStart) / 1e3)
            });
            continue;
          }
          live.setStage("Blind Verifier \u2014 Tournament Judge (Attempt 1)", attempt, maxAttempts);
          await live.flush();
          const judgeOutDir = join17(scratchRoot, "attempt-1-verifier-out");
          const judgeTarget = sel.selected;
          const judgeEnvSheet = supervisor.renderEnvCheatSheet(judgeTarget.worktreeDir, judgeOutDir);
          const runtimeRules2 = matchingRuntimeGuardrails(judgeTarget.changedFiles, guardrails);
          const judgePrompt = [
            "# Spec to Verify",
            "",
            item.spec_markdown,
            "",
            ...sel.mode === "judge_both" ? [buildTournamentVerifierSection(resA.outcome, resB.outcome), ""] : [],
            "## Changed Files",
            judgeTarget.changedFiles.map((f) => `- ${f}`).join("\n") || "- (none)",
            ...runtimeRules2.length > 0 ? ["", "## Active Runtime Guardrails", ...runtimeRules2.map((r) => `- **${r.title}** (\`${r.id}\`): ${r.check}`)] : [],
            "",
            judgeEnvSheet
          ].join("\n");
          const vRun = await runHarnessSession(harness, {
            role: "verifier",
            model: config.models.verifier,
            prompt: judgePrompt,
            systemPrompt: loadPromptTemplate(opts.repoDir, "verifier.md"),
            workspaceDir: judgeTarget.worktreeDir,
            homeDir: verifierHome,
            outDir: judgeOutDir,
            budgetUsd: Math.max(0.05, allowanceUsd - totalSpent),
            omitThinking,
            timeoutMs: config.limits.step_time_budget_sec * 1e3,
            forbiddenSecrets,
            signal: abortController.signal,
            onLiveEvent: (ev, s) => live.pushLine(ev, totalSpent + s)
          });
          totalSpent += vRun.spentUsd;
          const vRes = readVerifierResult(judgeOutDir, vRun.finalText);
          const vMedia = collectMediaFiles(judgeOutDir, "verifier", runId, 1, sandboxSecrets);
          mediaUploads.push(...vMedia.uploads);
          const vTrajPath = `runs/${runId}/trajectories/verifier-attempt-1.jsonl.gz`;
          mediaUploads.push({ path: vTrajPath, bytes: vRun.trajectoryGz });
          const chosen = sel.mode === "judge_both" && vRes.winner === "B" ? resB.outcome : sel.selected;
          winnerCandidate = chosen.candidate;
          if (chosen.sessionId) builderSessionId = chosen.sessionId;
          gitOut(opts.repoDir, ["reset", "--hard", chosen.sha]);
          lastCleanSha = chosen.sha;
          lastGates = { ...chosen.gates, verifier: vRes.verdict };
          attempts.push({
            attempt: 1,
            candidate: chosen.candidate,
            builder_report: chosen.builderReport,
            builder_complete: chosen.builderComplete,
            gates: lastGates,
            verifier_verdict: vRes.verdict,
            verifier_breakdown: vRes.breakdown,
            media: [...chosen.candidate === "A" ? resA.media.records : resB.media.records, ...vMedia.records],
            trajectories: { builder: resA.outcome.trajectoryPath, builder_b: resB.outcome.trajectoryPath, verifier: vTrajPath },
            cost_usd: Math.round((resA.outcome.spentUsd + resB.outcome.spentUsd + vRun.spentUsd) * 100) / 100,
            duration_sec: Math.round((Date.now() - attemptStart) / 1e3)
          });
          if (vRes.verdict === "pass") {
            finalOutcome = "passed";
            break;
          }
          if (vRes.verdict === "blocked") {
            blockedReason = vRes.owner_setup_needed ?? vRes.breakdown;
            finalOutcome = "blocked";
            break;
          }
          feedbackForNextAttempt = vRes.breakdown;
          continue;
        } finally {
          for (const wt of createdWorktrees) {
            try {
              gitOut(opts.repoDir, ["worktree", "remove", "--force", wt]);
            } catch {
            }
          }
        }
      }
      const attemptOut = join17(scratchRoot, `attempt-${attempt}-builder-out`);
      const envSheet = supervisor.renderEnvCheatSheet(opts.repoDir, attemptOut);
      live.setStage(`Builder (Attempt ${attempt}/${maxAttempts})`, attempt, maxAttempts);
      await live.flush();
      const prompt = [
        builderSessionId ? "" : item.spec_markdown,
        feedbackForNextAttempt ? `## Defects / Feedback to Fix (Attempt ${attempt})

${feedbackForNextAttempt}` : "",
        envSheet
      ].filter(Boolean).join("\n\n");
      const builderOut = await runHarnessSession(harness, {
        role: "builder",
        model: config.models.builder,
        prompt,
        systemPrompt: loadPromptTemplate(opts.repoDir, "builder.md"),
        workspaceDir: canonicalWorkspace,
        homeDir: builderHome,
        outDir: attemptOut,
        budgetUsd: Math.max(0.05, allowanceUsd - totalSpent),
        omitThinking,
        budgetFile: join17(opts.repoDir, ".bsf-budget"),
        resumeSessionId: builderSessionId,
        timeoutMs: config.limits.step_time_budget_sec * 1e3,
        forbiddenSecrets,
        signal: abortController.signal,
        pollSteer: async () => {
          const items = await pollInboxEnvelopes(opts.gh);
          return items.filter((x) => x.envelope.kind === "steer" && x.envelope.run_id === runId).map((x) => ({ id: x.ref, note: x.envelope.kind === "steer" ? x.envelope.note : "" }));
        },
        onSteerDelivered: async (note) => {
          await deleteInboxRef(opts.gh, note.id);
        },
        onLiveEvent: (ev, s) => live.pushLine(ev, totalSpent + s)
      });
      totalSpent += builderOut.spentUsd;
      if (builderOut.sessionId) builderSessionId = builderOut.sessionId;
      const builderResult = readBuilderResult(attemptOut, builderOut.finalText);
      const builderMedia = collectMediaFiles(attemptOut, "builder", runId, attempt, sandboxSecrets);
      mediaUploads.push(...builderMedia.uploads);
      const builderTrajPath = `runs/${runId}/trajectories/builder-attempt-${attempt}.jsonl.gz`;
      mediaUploads.push({ path: builderTrajPath, bytes: builderOut.trajectoryGz });
      rmSync8(join17(opts.repoDir, ".bsf-budget"), { force: true });
      const harnessErr = classifyHarnessError(harness.driver, `${builderOut.finalText}
${builderOut.stderr}
${builderResult.report}`);
      if (builderResult.owner_setup_needed || harnessErr) {
        blockedReason = harnessErr ?? builderResult.owner_setup_needed ?? "Owner setup needed.";
        finalOutcome = "blocked";
        attempts.push({
          attempt,
          builder_report: builderResult.report,
          builder_complete: false,
          owner_setup_needed: blockedReason,
          gates: { static: "skip", formal: "skip", prose: "skip", verifier: "blocked" },
          verifier_verdict: "blocked",
          verifier_breakdown: blockedReason,
          steer_notes_delivered: [...builderOut.deliveredSteers],
          media: builderMedia.records,
          trajectories: { builder: builderTrajPath },
          cost_usd: Math.round(builderOut.spentUsd * 100) / 100,
          duration_sec: Math.round((Date.now() - attemptStart) / 1e3)
        });
        break;
      }
      if (cancelled) {
        finalOutcome = "cancelled";
        blockedReason = "Run was cancelled before completion.";
        break;
      }
      const statusOut = gitOut(opts.repoDir, ["status", "--porcelain"]);
      if (builderOut.timedOut || builderOut.exitCode !== 0 && !statusOut) {
        const reason = builderOut.timedOut ? `Builder timed out after ${config.limits.step_time_budget_sec}s without finishing.` : `Builder exited with code ${builderOut.exitCode}: ${(builderOut.stderr || builderOut.finalText || "no error output").slice(0, 600)}`;
        feedbackForNextAttempt = reason;
        lastGates = { static: "fail", formal: "skip", prose: "skip", verifier: "skip" };
        attempts.push({
          attempt,
          builder_report: builderResult.report,
          builder_complete: false,
          gates: lastGates,
          verifier_verdict: "skip",
          verifier_breakdown: reason,
          steer_notes_delivered: [...builderOut.deliveredSteers],
          media: builderMedia.records,
          trajectories: { builder: builderTrajPath },
          cost_usd: Math.round(builderOut.spentUsd * 100) / 100,
          duration_sec: Math.round((Date.now() - attemptStart) / 1e3)
        });
        continue;
      }
      if (statusOut) {
        gitOut(opts.repoDir, ["add", "-A"]);
        gitOut(opts.repoDir, [
          "-c",
          "user.name=Software Factory",
          "-c",
          "user.email=factory@users.noreply.github.com",
          "commit",
          "-m",
          `factory(${item.pipeline}): ${item.title} [attempt ${attempt}]`
        ]);
      }
      const candidateSha = gitOut(opts.repoDir, ["rev-parse", "HEAD"]);
      const changedFiles = gitOut(opts.repoDir, ["diff", "--name-only", `${baseSha}..${candidateSha}`]).split(/\r?\n/).filter(Boolean);
      const fullDiff = gitOut(opts.repoDir, ["diff", `${baseSha}..${candidateSha}`]);
      live.setStage(`Deterministic Gates (Attempt ${attempt}/${maxAttempts})`, attempt, maxAttempts);
      await live.flush();
      const policyCheck = checkDiffPolicy(changedFiles, item.pipeline, policy);
      const secretHits = scanDiffForSecrets(fullDiff, forbiddenSecrets);
      if (!policyCheck.ok || secretHits.length > 0) {
        try {
          gitOut(opts.repoDir, ["reset", "--hard", lastCleanSha]);
        } catch {
        }
        feedbackForNextAttempt = [...policyCheck.violations, ...secretHits].join("\n");
        lastGates = { static: "fail", formal: "skip", prose: "skip", verifier: "skip" };
        attempts.push({
          attempt,
          builder_report: builderResult.report,
          builder_complete: builderResult.complete,
          gates: lastGates,
          verifier_verdict: "skip",
          verifier_breakdown: `Policy/secret gate failed:
${feedbackForNextAttempt}`,
          steer_notes_delivered: [...builderOut.deliveredSteers],
          media: builderMedia.records,
          trajectories: { builder: builderTrajPath },
          cost_usd: Math.round(builderOut.spentUsd * 100) / 100,
          duration_sec: Math.round((Date.now() - attemptStart) / 1e3)
        });
        continue;
      }
      lastCleanSha = candidateSha;
      const checksRes = await supervisor.runChecks(opts.repoDir);
      const staticGr = await runStaticGuardrails(opts.repoDir, changedFiles, guardrails, supervisor.sandboxEnv, supervisor.secrets);
      const staticOk = checksRes.ok && staticGr.ok;
      const formalGr = staticOk ? await runFormalGuardrails(opts.repoDir, changedFiles, guardrails, supervisor.sandboxEnv, supervisor.secrets) : { ok: false, ran: 0, failures: [] };
      const proseGr = staticOk && formalGr.ok ? await runProseGuardrails({ repoDir: opts.repoDir, changedFiles, list: guardrails, harness, model: config.models.prose }) : { ok: false, ran: 0, failures: [] };
      if (!staticOk || !formalGr.ok || !proseGr.ok) {
        const failLines = [];
        for (const r of checksRes.results.filter((x) => x.result.code !== 0)) {
          failLines.push(`Check \`${r.check.name}\` failed:
${(r.result.stderr || r.result.stdout).slice(0, 1500)}`);
        }
        for (const f of [...staticGr.failures, ...formalGr.failures, ...proseGr.failures]) {
          failLines.push(`Guardrail \`${f.id}\` (${f.title}):
${f.detail}`);
        }
        feedbackForNextAttempt = failLines.join("\n\n");
        lastGates = {
          static: staticOk ? "pass" : "fail",
          formal: formalGr.ran === 0 ? "skip" : formalGr.ok ? "pass" : "fail",
          prose: proseGr.ran === 0 ? "skip" : proseGr.ok ? "pass" : "fail",
          verifier: "skip"
        };
        attempts.push({
          attempt,
          builder_report: builderResult.report,
          builder_complete: builderResult.complete,
          gates: lastGates,
          verifier_verdict: "skip",
          verifier_breakdown: feedbackForNextAttempt,
          steer_notes_delivered: [...builderOut.deliveredSteers],
          media: builderMedia.records,
          trajectories: { builder: builderTrajPath },
          cost_usd: Math.round(builderOut.spentUsd * 100) / 100,
          duration_sec: Math.round((Date.now() - attemptStart) / 1e3)
        });
        continue;
      }
      live.setStage(`Blind Verifier (Attempt ${attempt}/${maxAttempts})`, attempt, maxAttempts);
      await live.flush();
      const verifierWorktree = join17(scratchRoot, `verifier-worktree-${attempt}`);
      const verifierOut = join17(scratchRoot, `attempt-${attempt}-verifier-out`);
      gitOut(opts.repoDir, ["worktree", "add", "--detach", verifierWorktree, candidateSha]);
      await supervisor.stopDaemons();
      await supervisor.startDaemons(opts.repoDir);
      const runtimeRules = matchingRuntimeGuardrails(changedFiles, guardrails);
      const verifierEnvSheet = supervisor.renderEnvCheatSheet(verifierWorktree, verifierOut);
      const verifierPrompt = [
        "# Spec to Verify",
        "",
        item.spec_markdown,
        "",
        "## Changed Files",
        changedFiles.map((f) => `- ${f}`).join("\n") || "- (none)",
        ...runtimeRules.length > 0 ? ["", "## Active Runtime Guardrails", ...runtimeRules.map((r) => `- **${r.title}** (\`${r.id}\`): ${r.check}`)] : [],
        "",
        verifierEnvSheet
      ].join("\n");
      let verifierOutRun;
      try {
        verifierOutRun = await runHarnessSession(harness, {
          role: "verifier",
          model: config.models.verifier,
          prompt: verifierPrompt,
          systemPrompt: loadPromptTemplate(opts.repoDir, "verifier.md"),
          workspaceDir: verifierWorktree,
          homeDir: verifierHome,
          outDir: verifierOut,
          budgetUsd: Math.max(0.05, allowanceUsd - totalSpent),
          omitThinking,
          timeoutMs: config.limits.step_time_budget_sec * 1e3,
          forbiddenSecrets,
          signal: abortController.signal,
          onLiveEvent: (ev, s) => live.pushLine(ev, totalSpent + s)
        });
      } finally {
        try {
          gitOut(opts.repoDir, ["worktree", "remove", "--force", verifierWorktree]);
        } catch {
        }
      }
      totalSpent += verifierOutRun.spentUsd;
      const verifierResult = readVerifierResult(verifierOut, verifierOutRun.finalText);
      const verifierMedia = collectMediaFiles(verifierOut, "verifier", runId, attempt, sandboxSecrets);
      mediaUploads.push(...verifierMedia.uploads);
      const verifierTrajPath = `runs/${runId}/trajectories/verifier-attempt-${attempt}.jsonl.gz`;
      mediaUploads.push({ path: verifierTrajPath, bytes: verifierOutRun.trajectoryGz });
      lastGates = {
        static: "pass",
        formal: formalGr.ran === 0 ? "skip" : "pass",
        prose: proseGr.ran === 0 ? "skip" : "pass",
        verifier: verifierResult.verdict
      };
      attempts.push({
        attempt,
        builder_report: builderResult.report,
        builder_complete: builderResult.complete,
        gates: lastGates,
        verifier_verdict: verifierResult.verdict,
        verifier_breakdown: verifierResult.breakdown,
        steer_notes_delivered: [...builderOut.deliveredSteers],
        media: [...builderMedia.records, ...verifierMedia.records],
        trajectories: { builder: builderTrajPath, verifier: verifierTrajPath },
        cost_usd: Math.round((builderOut.spentUsd + verifierOutRun.spentUsd) * 100) / 100,
        duration_sec: Math.round((Date.now() - attemptStart) / 1e3)
      });
      if (verifierResult.verdict === "pass") {
        finalOutcome = "passed";
        break;
      }
      if (verifierResult.verdict === "blocked") {
        blockedReason = verifierResult.owner_setup_needed ?? verifierResult.breakdown;
        finalOutcome = "blocked";
        break;
      }
      feedbackForNextAttempt = verifierResult.breakdown;
      await supervisor.stopDaemons();
      await supervisor.startDaemons(opts.repoDir);
    }
    if (cancelled) {
      finalOutcome = "cancelled";
      blockedReason ??= "Run was cancelled before completion.";
    }
    let sessionBlobPath = null;
    if (builderSessionId && config.data.sessions !== "never") {
      const sessFile = findClaudeSessionFile(builderHome, builderSessionId);
      if (sessFile) {
        const encryptSecret = opts.repoIsPublic && config.data.sessions === "auto" ? opts.appPrivateKey : void 0;
        sessionBlobPath = `runs/${runId}/sessions/builder-session.jsonl.gz`;
        mediaUploads.push({ path: sessionBlobPath, bytes: sealSessionBlob(readFileSync9(sessFile), encryptSecret) });
      }
    }
    let mediaCommitSha = await store.uploadMediaFiles(mediaUploads, `media: ${runId}`);
    const headSha = gitOut(opts.repoDir, ["rev-parse", "HEAD"]);
    let prNumber = item.pr;
    let presenterSummary = null;
    const presenterMedia = [];
    if (!cancelled && headSha !== baseSha) {
      const pushToken = await opts.gh.accessToken();
      if (pushToken) {
        try {
          gitOut(opts.repoDir, ["config", "--local", "--unset-all", "http.https://github.com/.extraheader"]);
        } catch {
        }
        const basic = Buffer.from(`x-access-token:${pushToken}`, "utf8").toString("base64");
        try {
          execFileSync4("git", ["push", "--force-with-lease", "origin", `HEAD:refs/heads/${workBranch}`], {
            cwd: opts.repoDir,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
            env: {
              ...process.env,
              GIT_CONFIG_COUNT: "1",
              GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
              GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`
            }
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          throw new Error(msg.replaceAll(basic, "[redacted]").replaceAll(pushToken, "[redacted]"));
        }
      } else {
        gitOut(opts.repoDir, ["push", "--force-with-lease", "origin", `HEAD:refs/heads/${workBranch}`]);
      }
      const diffShortStat = gitOut(opts.repoDir, ["diff", "--shortstat", `${baseSha}..HEAD`]);
      const diffStat = parseShortStat(diffShortStat);
      const diffStatText = gitOut(opts.repoDir, ["diff", "--stat", `${baseSha}..HEAD`]);
      let diffExcerpt = "";
      try {
        diffExcerpt = gitOut(opts.repoDir, ["diff", `${baseSha}..HEAD`]);
      } catch {
        diffExcerpt = diffStatText;
      }
      const uploadByPath = new Map(mediaUploads.map((u) => [u.path, u.bytes]));
      const collectedMedia = attempts.flatMap((a) => [...a.media]);
      const presenterArtifacts = collectedMedia.map((m) => {
        const bytes = uploadByPath.get(m.path);
        const textExcerpt = bytes && (m.kind === "text" || m.kind === "json") ? bytes.toString("utf8").slice(0, 1200) : void 0;
        return textExcerpt !== void 0 ? { media: m, textExcerpt } : { media: m };
      });
      const updatingExistingPr = prNumber !== null;
      const presenter = await runPrPresenter({
        repoDir: opts.repoDir,
        repo: opts.gh.repo,
        runId,
        title: item.title,
        pipeline: item.pipeline,
        mode,
        outcome: finalOutcome,
        updatingExistingPr,
        specMarkdown: item.spec_markdown,
        diffStatText,
        diffStat,
        diffExcerpt,
        gates: lastGates,
        attempts,
        blockedReason,
        artifacts: presenterArtifacts,
        mediaCommitSha,
        harness,
        model: config.models.chief_of_staff,
        sandboxSecrets
      });
      if (presenter && presenter.generatedJsx.length > 0) {
        const jsxUploads = presenter.generatedJsx.map((j) => ({
          path: j.path,
          bytes: Buffer.from(j.code, "utf8")
        }));
        const nextSha = await store.uploadMediaFiles(jsxUploads, `media: ${runId} presenter visuals`);
        if (nextSha) mediaCommitSha = nextSha;
        presenterMedia.push(...presenter.generatedMedia);
        if (attempts.length > 0) {
          const lastIdx = attempts.length - 1;
          const prevLast = attempts[lastIdx];
          attempts[lastIdx] = {
            ...prevLast,
            media: [...prevLast.media, ...presenter.generatedMedia]
          };
        }
      }
      const allMediaForPr = [...collectedMedia, ...presenterMedia];
      const elapsedSec = Math.max(1, Math.round((Date.now() - startedAt.getTime()) / 1e3));
      const prBody = renderPrBody({
        repo: opts.gh.repo,
        runId,
        pipeline: item.pipeline,
        outcome: finalOutcome,
        gates: lastGates,
        attempts,
        durationSec: elapsedSec,
        costUsd: Math.round(totalSpent * 100) / 100,
        diffStat,
        blockedReason,
        presenterMarkdown: presenter?.markdown ?? null,
        media: allMediaForPr,
        mediaCommitSha,
        chatId: item.chat_id ?? null,
        actionsRunId: opts.actionsRunId ?? null,
        issue: item.issue
      });
      const prTitle = presenter?.suggestedTitle ?? item.title;
      if (presenter?.markdown) {
        presenterSummary = presenter.markdown.replace(/^#+\s+.*$/gm, "").trim().slice(0, 1200);
      }
      if (prNumber) {
        await opts.gh.send("PATCH", `repos/${opts.gh.repo}/pulls/${prNumber}`, { title: prTitle, body: prBody });
        if (presenter?.revisionNote) {
          await opts.gh.send("POST", `repos/${opts.gh.repo}/issues/${prNumber}/comments`, {
            body: `**Revision update:**

${presenter.revisionNote}`
          }).catch(() => void 0);
        }
      } else {
        const pr = await opts.gh.send("POST", `repos/${opts.gh.repo}/pulls`, {
          title: prTitle,
          head: workBranch,
          base: baseBranch,
          body: prBody,
          draft: finalOutcome !== "passed"
        });
        prNumber = pr.number;
      }
      const mayAutoMerge = finalOutcome === "passed" && prNumber !== null && config.pipelines[item.pipeline].auto_merge && policy.pipelines[item.pipeline].requires !== "trusted_human_approval";
      if (mayAutoMerge && prNumber !== null) {
        try {
          await opts.gh.send("PUT", `repos/${opts.gh.repo}/pulls/${prNumber}/merge`, {
            merge_method: "squash",
            commit_title: `${prTitle} (#${prNumber})`
          });
          autoMerged = true;
        } catch {
        }
      }
    }
    const endedAt = /* @__PURE__ */ new Date();
    const runDoc = {
      schema: "run/2",
      id: runId,
      work_item: item.id,
      pipeline: item.pipeline,
      mode,
      pr: prNumber,
      issue: item.issue,
      head_sha: headSha,
      actions_run_id: opts.actionsRunId ?? null,
      started_at: startedAt.toISOString(),
      ended_at: endedAt.toISOString(),
      duration_sec: Math.max(1, Math.round((endedAt.getTime() - startedAt.getTime()) / 1e3)),
      cost_usd: Math.round(totalSpent * 100) / 100,
      outcome: finalOutcome,
      ...winnerCandidate ? { winner_candidate: winnerCandidate } : {},
      gates: lastGates,
      attempts,
      sandbox_edits: [...supervisor.recordedEdits],
      ...mediaCommitSha ? { media_commit_sha: mediaCommitSha } : {},
      harness_driver: harness.driver,
      billing_mode: harness.billingMode
    };
    const nextItem = {
      ...item,
      status: autoMerged ? "merged" : finalOutcome === "passed" ? "pr_open" : finalOutcome === "blocked" ? "blocked" : "escalated",
      pr: prNumber,
      branch: workBranch,
      attempts: item.attempts + attempts.length,
      spent_usd: Math.round((item.spent_usd + totalSpent) * 100) / 100,
      latest_session_run_id: sessionBlobPath ? runId : item.latest_session_run_id ?? null,
      builder_session_id: builderSessionId,
      blocked_reason: blockedReason,
      updated_at: endedAt.toISOString()
    };
    await store.recordSpend(totalSpent, endedAt);
    await store.saveWorkAndRun(nextItem, runDoc);
    const lastAttempt = attempts[attempts.length - 1];
    const cardOutcome = finalOutcome === "passed" ? "passed" : finalOutcome === "blocked" ? "blocked" : "escalated";
    const summaryText = (cardOutcome === "blocked" ? blockedReason : presenterSummary || lastAttempt?.verifier_breakdown || lastAttempt?.builder_report) || "Pipeline run finished.";
    const prPart = prNumber ? ` (PR #${prNumber})` : "";
    const cleanBlocked = (blockedReason ?? "setup required").trim().replace(/\.+$/, "");
    const costLabel = harness.billingMode === "subscription" ? `Included (~$${runDoc.cost_usd.toFixed(2)} est.)` : `$${runDoc.cost_usd.toFixed(2)}`;
    const replyText = cardOutcome === "passed" ? `Finished **${item.title}**${prPart} \u2014 all checks and independent verification passed (${costLabel}). Reply here to review, request revisions, or start the next step.` : cardOutcome === "blocked" ? `**${item.title}** paused and needs your help${prPart}: ${cleanBlocked}. Reply here once it is ready or tell me how you want to proceed.` : finalOutcome === "cancelled" ? `**${item.title}** was cancelled before it finished${prPart}. Reply here if you want to start a fresh run.` : `**${item.title}** finished with open issues after ${attempts.length} attempt${attempts.length === 1 ? "" : "s"}${prPart}. Reply here to adjust the plan or try another round.`;
    await postChatSummary(endedAt, runDoc, cardOutcome, prNumber, summaryText, replyText, lastAttempt?.media ?? []);
    if (checkRunId) {
      await opts.gh.send("PATCH", `repos/${opts.gh.repo}/check-runs/${checkRunId}`, {
        status: "completed",
        conclusion: finalOutcome === "passed" ? "success" : finalOutcome === "cancelled" ? "cancelled" : "failure",
        completed_at: endedAt.toISOString(),
        output: { title: finalOutcome === "passed" ? "Factory verification passed" : `Factory run ${finalOutcome}`, summary: renderGateBadges(lastGates) }
      }).catch(() => void 0);
    }
    return runDoc;
  } catch (err) {
    const endedAt = /* @__PURE__ */ new Date();
    const isCancelled = cancelled;
    const errText2 = isCancelled ? "Run was cancelled before completion." : (err instanceof Error ? err.message : String(err)).slice(0, 600);
    const failedOutcome = isCancelled ? "cancelled" : "failed";
    const failedRun = {
      schema: "run/2",
      id: runId,
      work_item: item.id,
      pipeline: item.pipeline,
      mode,
      pr: item.pr,
      issue: item.issue,
      head_sha: baseSha,
      actions_run_id: opts.actionsRunId ?? null,
      started_at: startedAt.toISOString(),
      ended_at: endedAt.toISOString(),
      duration_sec: Math.max(1, Math.round((endedAt.getTime() - startedAt.getTime()) / 1e3)),
      cost_usd: Math.round(totalSpent * 100) / 100,
      outcome: failedOutcome,
      gates: lastGates,
      attempts,
      sandbox_edits: [...supervisor.recordedEdits],
      harness_driver: harness.driver,
      billing_mode: harness.billingMode
    };
    const failedItem = {
      ...item,
      status: "escalated",
      branch: workBranch,
      attempts: item.attempts + attempts.length,
      spent_usd: Math.round((item.spent_usd + totalSpent) * 100) / 100,
      blocked_reason: errText2,
      updated_at: endedAt.toISOString()
    };
    await store.recordSpend(totalSpent, endedAt).catch(() => void 0);
    await store.saveWorkAndRun(failedItem, failedRun).catch(() => void 0);
    const replyText = isCancelled ? `**${item.title}** was cancelled before it finished. Reply here if you want to start a fresh run.` : `**${item.title}** stopped unexpectedly: ${errText2}. Reply here to retry or adjust the plan.`;
    await postChatSummary(endedAt, failedRun, "failed", item.pr, errText2, replyText, []);
    if (checkRunId) {
      await opts.gh.send("PATCH", `repos/${opts.gh.repo}/check-runs/${checkRunId}`, {
        status: "completed",
        conclusion: isCancelled ? "cancelled" : "failure",
        completed_at: endedAt.toISOString(),
        output: { title: isCancelled ? "Factory run cancelled" : "Factory run failed", summary: errText2 }
      }).catch(() => void 0);
    }
    if (isCancelled) return failedRun;
    throw err;
  } finally {
    process.off("SIGTERM", onSignal);
    process.off("SIGINT", onSignal);
    await supervisor.stopAll();
    await live.close();
    rmSync8(scratchRoot, { recursive: true, force: true });
  }
}
async function markWorkItemAborted(opts) {
  const store = new FactoryStore(opts.gh);
  const item = await store.readWorkItem(opts.workItemId);
  if (!item || item.status !== "queued" && item.status !== "running") return false;
  const now = (/* @__PURE__ */ new Date()).toISOString();
  await store.saveWorkAndRun({
    ...item,
    status: "escalated",
    blocked_reason: opts.reason,
    updated_at: now
  });
  await reapStaleLiveRefs(opts.gh, { workItem: opts.workItemId }).catch(() => 0);
  if (item.chat_id) {
    try {
      const chat = await store.readChat(item.chat_id);
      if (chat) {
        await store.saveChat({
          ...chat,
          updated_at: now,
          turns: [
            ...chat.turns,
            {
              id: `t_${ulid()}`,
              role: "assistant",
              actor: "factory-pipeline",
              at: now,
              text: `**${item.title}** stopped before finishing: ${opts.reason}. Reply here to retry.`
            }
          ]
        });
      }
    } catch {
    }
  }
  return true;
}

// src/chat/chief-of-staff.ts
import { existsSync as existsSync11, mkdirSync as mkdirSync9, readdirSync as readdirSync4, readFileSync as readFileSync10, rmSync as rmSync9, statSync as statSync2, writeFileSync as writeFileSync11 } from "node:fs";
import { basename, extname as extname2, join as join18, posix } from "node:path";
import { tmpdir as tmpdir8 } from "node:os";
var import_yaml3 = __toESM(require_dist2(), 1);
var MAX_ARTIFACT_FILE_BYTES = 25 * 1024 * 1024;
var MAX_ARTIFACT_TOTAL_BYTES = 50 * 1024 * 1024;
function loadChiefPrompt(repoDir) {
  for (const p of [join18(repoDir, ".factory", "prompts", "chief-of-staff.md"), join18(repoDir, "templates", "prompts", "chief-of-staff.md")]) {
    if (existsSync11(p)) return readFileSync10(p, "utf8").trim();
  }
  return "You are the Software Factory Chief of Staff. Answer questions plainly, propose specs for work, or delegate directly when asked.";
}
function classifyAttachment(filename) {
  const ext2 = extname2(filename).toLowerCase();
  const map = {
    ".png": { kind: "image", mime: "image/png", isText: false },
    ".jpg": { kind: "image", mime: "image/jpeg", isText: false },
    ".jpeg": { kind: "image", mime: "image/jpeg", isText: false },
    ".webp": { kind: "image", mime: "image/webp", isText: false },
    ".gif": { kind: "image", mime: "image/gif", isText: false },
    ".svg": { kind: "image", mime: "image/svg+xml", isText: true },
    ".mp4": { kind: "video", mime: "video/mp4", isText: false },
    ".webm": { kind: "video", mime: "video/webm", isText: false },
    ".mov": { kind: "video", mime: "video/quicktime", isText: false },
    ".mp3": { kind: "audio", mime: "audio/mpeg", isText: false },
    ".wav": { kind: "audio", mime: "audio/wav", isText: false },
    ".ogg": { kind: "audio", mime: "audio/ogg", isText: false },
    ".m4a": { kind: "audio", mime: "audio/mp4", isText: false },
    ".pdf": { kind: "document", mime: "application/pdf", isText: false },
    ".docx": { kind: "document", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", isText: false },
    ".pptx": { kind: "document", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", isText: false },
    ".xlsx": { kind: "document", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", isText: false },
    ".md": { kind: "document", mime: "text/markdown", isText: true },
    ".txt": { kind: "document", mime: "text/plain", isText: true },
    ".html": { kind: "document", mime: "text/html", isText: true },
    ".csv": { kind: "data", mime: "text/csv", isText: true },
    ".tsv": { kind: "data", mime: "text/tab-separated-values", isText: true },
    ".json": { kind: "data", mime: "application/json", isText: true },
    ".yaml": { kind: "data", mime: "text/yaml", isText: true },
    ".yml": { kind: "data", mime: "text/yaml", isText: true },
    ".js": { kind: "code", mime: "text/javascript", isText: true },
    ".ts": { kind: "code", mime: "text/typescript", isText: true },
    ".jsx": { kind: "code", mime: "text/jsx", isText: true },
    ".tsx": { kind: "code", mime: "text/tsx", isText: true },
    ".py": { kind: "code", mime: "text/x-python", isText: true },
    ".sh": { kind: "code", mime: "text/x-shellscript", isText: true },
    ".sql": { kind: "code", mime: "application/sql", isText: true },
    ".css": { kind: "code", mime: "text/css", isText: true }
  };
  return map[ext2] ?? { kind: "file", mime: "application/octet-stream", isText: false };
}
function sanitizeFilename(name) {
  const base = basename(name).replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+/, "");
  return base || "artifact.bin";
}
function collectFilesRecursive(dir, prefix2 = "") {
  if (!existsSync11(dir)) return [];
  const out = [];
  for (const name of readdirSync4(dir).sort()) {
    if (name.startsWith(".")) continue;
    const full = join18(dir, name);
    const st = statSync2(full);
    const rel = prefix2 ? `${prefix2}/${name}` : name;
    if (st.isDirectory()) out.push(...collectFilesRecursive(full, rel));
    else if (st.isFile()) out.push({ rel, full, size: st.size });
  }
  return out;
}
function collectChatArtifacts(opts) {
  const artifactsDir = join18(opts.outDir, "artifacts");
  const files = collectFilesRecursive(artifactsDir);
  const records = [];
  const uploads = [];
  const warnings = [];
  let totalBytes = 0;
  for (const f of files) {
    if (f.size > MAX_ARTIFACT_FILE_BYTES) {
      warnings.push(`Skipped artifact ${f.rel} (exceeds 25 MB limit).`);
      continue;
    }
    if (totalBytes + f.size > MAX_ARTIFACT_TOTAL_BYTES) {
      warnings.push(`Skipped artifact ${f.rel} (turn total exceeds 50 MB limit).`);
      continue;
    }
    const bytes = readFileSync10(f.full);
    const meta = classifyAttachment(f.rel);
    if (meta.isText) {
      const hits = scanDiffForSecrets(bytes.toString("utf8"), opts.secrets);
      if (hits.length > 0) {
        warnings.push(`Blocked artifact ${f.rel} because it contained a secret (${hits[0]}).`);
        continue;
      }
    }
    totalBytes += f.size;
    const safeRel = f.rel.split("/").map(sanitizeFilename).join("/");
    const mediaPath = `chats/${opts.chatId}/artifacts/${opts.turnId}/${safeRel}`;
    records.push({ name: basename(f.rel), mime: meta.mime, size: f.size, path: mediaPath, kind: meta.kind });
    uploads.push({ path: mediaPath, bytes });
  }
  return { records, uploads, warnings };
}
function validateDefinitionEdits(opts) {
  const errors = [];
  const resolved = [];
  let syncedGuardrailsMd = null;
  if (opts.edits.length === 0) {
    return { ok: false, errors: ["At least one file edit is required."], resolvedEdits: [] };
  }
  for (const raw of opts.edits) {
    const norm = posix.normalize(raw.path.replace(/\\/g, "/").replace(/^\.\//, ""));
    if (!norm || norm.startsWith("/") || norm.startsWith("..") || norm.includes("/../")) {
      errors.push(`Invalid file path: ${raw.path}`);
      continue;
    }
    if (norm.startsWith(".github/workflows/")) {
      errors.push(`${norm} is a GitHub Actions workflow and must go through the full definition pipeline.`);
      continue;
    }
    const isProtected = opts.policy.paths.protected.some((p) => minimatch(norm, p, { dot: true }));
    if (isProtected) {
      errors.push(`${norm} is a protected path and cannot be edited directly by Chief of Staff.`);
      continue;
    }
    const isDefinition = opts.policy.paths.definition.some((p) => minimatch(norm, p, { dot: true }));
    const isGuardrail = opts.policy.paths.guardrails.some((p) => minimatch(norm, p, { dot: true }));
    if (!isDefinition && !isGuardrail) {
      errors.push(`${norm} is outside factory definition/guardrails paths; use a pipeline for repository code changes.`);
      continue;
    }
    const secretHits = scanDiffForSecrets(raw.content, opts.secrets);
    if (secretHits.length > 0) {
      errors.push(`${norm}: ${secretHits.join(" ")}`);
      continue;
    }
    try {
      if (norm === ".factory/definition/factory.yaml") {
        assertValid("factory", import_yaml3.default.parse(raw.content));
      } else if (norm === ".factory/definition/policy.yaml") {
        assertValid("policy", import_yaml3.default.parse(raw.content));
      } else if (norm === ".factory/sandbox/sandbox.json") {
        assertValid("sandbox", JSON.parse(raw.content));
      } else if (norm === ".factory/guardrails/guardrails.yaml") {
        const parsed = assertValid("guardrails", import_yaml3.default.parse(raw.content));
        syncedGuardrailsMd = renderGuardrailsMarkdown(parsed);
      }
    } catch (err) {
      errors.push(`Schema validation failed for ${norm}: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    const abs = join18(opts.repoDir, norm);
    const prev = existsSync11(abs) ? readFileSync10(abs, "utf8") : void 0;
    resolved.push({
      path: norm,
      content: raw.content,
      ...prev !== void 0 ? { previous_content: prev } : {}
    });
  }
  if (syncedGuardrailsMd !== null && !resolved.some((e) => e.path === ".factory/guardrails/GUARDRAILS.md")) {
    const mdAbs = join18(opts.repoDir, ".factory", "guardrails", "GUARDRAILS.md");
    const prevMd = existsSync11(mdAbs) ? readFileSync10(mdAbs, "utf8") : void 0;
    resolved.push({
      path: ".factory/guardrails/GUARDRAILS.md",
      content: syncedGuardrailsMd,
      ...prevMd !== void 0 ? { previous_content: prevMd } : {}
    });
  }
  return { ok: errors.length === 0, errors, resolvedEdits: resolved };
}
async function applyDefinitionEdit(opts) {
  const config = loadFactoryConfig(opts.repoDir);
  const policy = loadPolicyConfig(opts.repoDir);
  const check = validateDefinitionEdits({ repoDir: opts.repoDir, edits: opts.edit.edits, policy, secrets: opts.secrets });
  if (!check.ok) {
    throw new Error(`Definition edit rejected: ${check.errors.join("; ")}`);
  }
  const repoInfo = await opts.gh.get(`repos/${opts.gh.repo}`);
  const baseBranch = repoInfo.default_branch;
  const baseRef = await opts.gh.get(`repos/${opts.gh.repo}/git/ref/heads/${encodeURIComponent(baseBranch)}`);
  const baseSha = baseRef.object.sha;
  const baseCommit = await opts.gh.get(`repos/${opts.gh.repo}/git/commits/${baseSha}`);
  const treeEntries = [];
  for (const file of check.resolvedEdits) {
    const blob = await opts.gh.send("POST", `repos/${opts.gh.repo}/git/blobs`, {
      content: file.content,
      encoding: "utf-8"
    });
    treeEntries.push({ path: file.path, mode: "100644", type: "blob", sha: blob.sha });
  }
  const tree = await opts.gh.send("POST", `repos/${opts.gh.repo}/git/trees`, {
    base_tree: baseCommit.tree.sha,
    tree: treeEntries
  });
  const commit = await opts.gh.send("POST", `repos/${opts.gh.repo}/git/commits`, {
    message: `factory(definition): ${opts.edit.summary}`,
    tree: tree.sha,
    parents: [baseSha]
  });
  const branchName = `factory/definition/chat-${opts.edit.id.replace(/[^a-zA-Z0-9_-]/g, "").slice(-10).toLowerCase()}`;
  await opts.gh.send("POST", `repos/${opts.gh.repo}/git/refs`, {
    ref: `refs/heads/${branchName}`,
    sha: commit.sha
  });
  const prBody = renderDefinitionEditPrBody({
    repo: opts.gh.repo,
    actor: opts.actor,
    summary: opts.edit.summary,
    edits: check.resolvedEdits,
    autoMerged: config.pipelines.definition.auto_merge,
    chatId: opts.chat.id
  });
  const pr = await opts.gh.send("POST", `repos/${opts.gh.repo}/pulls`, {
    title: `factory(definition): ${opts.edit.summary}`,
    head: branchName,
    base: baseBranch,
    body: prBody
  });
  let merged = false;
  if (config.pipelines.definition.auto_merge) {
    try {
      await opts.gh.send("PUT", `repos/${opts.gh.repo}/pulls/${pr.number}/merge`, {
        merge_method: "squash"
      });
      merged = true;
    } catch {
    }
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const appliedEdit = {
    ...opts.edit,
    edits: check.resolvedEdits,
    applied_pr: pr.number,
    applied_sha: commit.sha,
    auto_applied: merged
  };
  const confirmTurn = {
    id: `t_${ulid()}`,
    role: "assistant",
    actor: "chief-of-staff",
    at: now,
    text: merged ? `Applied and merged **${opts.edit.summary}** in PR #${pr.number} (\`${commit.sha.slice(0, 7)}\`).` : `Opened PR #${pr.number} for **${opts.edit.summary}** (\`${commit.sha.slice(0, 7)}\`). It passed schema and policy validation and is ready to merge.`,
    proposed_definition_edit: appliedEdit
  };
  await opts.store.saveChat({
    ...opts.chat,
    updated_at: now,
    turns: [...opts.chat.turns, confirmTurn]
  });
  return { pr: pr.number, sha: commit.sha, merged };
}
async function launchWorkItemFromSpec(opts) {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const id = `wi_${ulid()}`;
  let issueNum = opts.chat.issue ?? null;
  if (issueNum === null) {
    try {
      const created = await opts.gh.send("POST", `repos/${opts.gh.repo}/issues`, {
        title: opts.spec.title,
        body: formatSpecBlock(id, opts.spec)
      });
      issueNum = created.number;
    } catch {
    }
  }
  const item = {
    schema: "work-item/2",
    id,
    pipeline: opts.spec.pipeline,
    status: "queued",
    title: opts.spec.title,
    chat_id: opts.chat.id,
    issue: issueNum,
    pr: null,
    branch: null,
    spec_markdown: opts.spec.spec_markdown,
    spec_version: opts.spec.version,
    candidates: opts.spec.candidates ?? 1,
    agreed_at: now,
    attempts: 0,
    spent_usd: 0,
    blocked_reason: null,
    waiting: null,
    created_at: now,
    updated_at: now
  };
  await opts.store.saveWorkAndRun(item);
  try {
    const repoInfo = await opts.gh.get(`repos/${opts.gh.repo}`);
    await opts.gh.send("POST", `repos/${opts.gh.repo}/actions/workflows/factory-work.yml/dispatches`, {
      ref: repoInfo.default_branch,
      inputs: { work_item: item.id, pipeline: item.pipeline, mode: item.candidates === 2 ? "tournament" : "standard" }
    });
  } catch (err) {
    const reason = `The run could not be started: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`;
    await opts.store.saveWorkAndRun({ ...item, status: "escalated", blocked_reason: reason });
    throw new Error(reason);
  }
  const launchTurn = {
    id: `t_${ulid()}`,
    role: "assistant",
    actor: "chief-of-staff",
    at: now,
    text: `Started **${item.title}** on the **${item.pipeline.replace("_", " ")}** pipeline${item.candidates === 2 ? " (Best-of-2 Tournament)" : ""}.`,
    launched_work_item: item.id
  };
  await opts.store.saveChat({ ...opts.chat, issue: issueNum, updated_at: now, turns: [...opts.chat.turns, launchTurn] });
  return item;
}
function parseChiefReply(rawText) {
  const fenced = /```json\s*([\s\S]*?)```/i.exec(rawText);
  if (fenced?.[1]) {
    try {
      const obj = JSON.parse(fenced[1]);
      const reply = typeof obj["reply"] === "string" ? obj["reply"] : rawText.replace(fenced[0], "").trim();
      const action = obj["action"];
      if (action === "propose_spec" && typeof obj["title"] === "string" && typeof obj["spec_markdown"] === "string") {
        return {
          reply,
          proposed_spec: {
            version: Number(obj["version"] ?? 1),
            pipeline: obj["pipeline"] ?? "product_work",
            title: obj["title"],
            spec_markdown: obj["spec_markdown"],
            candidates: obj["candidates"] === 2 ? 2 : 1
          }
        };
      }
      if (typeof action === "string" && action.startsWith("start_") && typeof obj["title"] === "string") {
        const map = {
          start_product_work: "product_work",
          start_gardening: "gardening",
          start_hardening: "hardening",
          start_conflict_fix: "conflict",
          start_definition_change: "definition"
        };
        return {
          reply,
          launch: {
            pipeline: map[action] ?? "product_work",
            title: obj["title"],
            spec_markdown: typeof obj["spec_markdown"] === "string" ? obj["spec_markdown"] : obj["title"],
            candidates: obj["candidates"] === 2 ? 2 : 1
          }
        };
      }
      if (action === "steer_active_run" && typeof obj["run_id"] === "string" && typeof obj["note"] === "string") {
        return { reply, steer: { run_id: obj["run_id"], note: obj["note"] } };
      }
      if (action === "edit_factory_definition" && typeof obj["summary"] === "string" && Array.isArray(obj["edits"])) {
        const edits = [];
        for (const item of obj["edits"]) {
          if (item && typeof item === "object" && typeof item["path"] === "string" && typeof item["content"] === "string") {
            edits.push({
              path: item["path"],
              content: item["content"]
            });
          }
        }
        if (edits.length > 0) {
          return {
            reply,
            definition_edit: {
              summary: obj["summary"],
              edits,
              ...typeof obj["auto_apply"] === "boolean" ? { auto_apply: obj["auto_apply"] } : {}
            }
          };
        }
      }
    } catch {
    }
  }
  return { reply: rawText.trim() || "I checked the repository and factory state." };
}
function formatTurnForHistory(t) {
  const parts = [
    `${t.role === "user" ? `User (${t.actor})` : t.actor === "factory-pipeline" ? "Factory Pipeline Result" : "Chief of Staff"}:
${t.text}`
  ];
  if (t.attachments && t.attachments.length > 0) {
    parts.push(`Attached files: ${t.attachments.map((a) => `${a.name} (${a.mime}, ${a.size} bytes)`).join(", ")}`);
  }
  if (t.artifacts && t.artifacts.length > 0) {
    parts.push(`Generated artifacts: ${t.artifacts.map((a) => `${a.name} (${a.mime})`).join(", ")}`);
  }
  if (t.launched_work_item) {
    parts.push(`[Launched work item: ${t.launched_work_item}]`);
  }
  if (t.pipeline_result) {
    const r = t.pipeline_result;
    parts.push(`[Pipeline ${r.pipeline} (${r.work_item_id}) ${r.outcome}${r.pr ? `, PR #${r.pr}` : ""}, $${r.cost_usd.toFixed(2)}: ${r.summary.slice(0, 400)}]`);
  }
  if (t.proposed_definition_edit) {
    const d = t.proposed_definition_edit;
    const status = d.applied_pr ? `applied in PR #${d.applied_pr}` : "awaiting approval";
    parts.push(`[Definition edit (${status}): ${d.summary} (${d.edits.map((e) => e.path).join(", ")})]`);
  }
  return parts.join("\n");
}
async function handleChatTurn(opts) {
  const config = loadFactoryConfig(opts.repoDir);
  const policy = loadPolicyConfig(opts.repoDir);
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const existing = await opts.store.readChat(opts.chatId);
  const chat = existing ?? {
    schema: "chat/1",
    id: opts.chatId,
    title: opts.title ?? opts.text.slice(0, 72).trim(),
    issue: opts.issue ?? null,
    created_at: now,
    updated_at: now,
    spent_usd: 0,
    turns: []
  };
  const slash = parseSlashCommand(opts.text);
  if (slash?.kind === "approve") {
    const lastSpec = [...chat.turns].reverse().find((t) => t.proposed_spec !== void 0)?.proposed_spec;
    if (lastSpec) {
      await launchWorkItemFromSpec({ gh: opts.gh, store: opts.store, chat, spec: slash.candidates ? { ...lastSpec, candidates: slash.candidates } : lastSpec, actor: opts.actor });
      return await opts.store.readChat(chat.id) ?? chat;
    }
  }
  const userTurn = {
    id: `t_${ulid()}`,
    role: "user",
    actor: opts.actor,
    at: now,
    text: opts.text,
    ...opts.attachments && opts.attachments.length > 0 ? { attachments: opts.attachments } : {}
  };
  const withUser = { ...chat, updated_at: now, turns: [...chat.turns, userTurn] };
  await opts.store.saveChat(withUser);
  if (opts.onUserSaved) await opts.onUserSaved();
  const remainingUsd = Math.max(0.05, config.limits.chat_thread_usd - chat.spent_usd);
  const scratchDir = join18(tmpdir8(), `bsf-chat-${chat.id}-${Date.now().toString(36)}`);
  const homeDir = join18(scratchDir, "home");
  const inDir = join18(scratchDir, "in");
  const outDir = join18(scratchDir, "out");
  const artifactsDir = join18(outDir, "artifacts");
  mkdirSync9(homeDir, { recursive: true });
  mkdirSync9(inDir, { recursive: true });
  mkdirSync9(artifactsDir, { recursive: true });
  const recentAttachments = withUser.turns.flatMap((t) => (t.attachments ?? []).map((a) => ({ turnId: t.id, att: a }))).slice(-10);
  const materializedFiles = [];
  for (const { att } of recentAttachments) {
    try {
      const rawB64 = await opts.store.media.read(att.path);
      if (!rawB64) continue;
      const localPath = join18(inDir, sanitizeFilename(att.name));
      writeFileSync11(localPath, Buffer.from(rawB64, "base64"));
      materializedFiles.push(`- \`${localPath}\` (${att.mime}, ${att.size} bytes)`);
    } catch {
    }
  }
  opts.live.setStage("Chief of Staff thinking\u2026");
  await opts.live.flush();
  const harness = resolveHarness(config, process.env, opts.anthropicApiKey);
  const secrets = [harness.authSecret].filter(Boolean);
  try {
    const MAX_HISTORY_TURNS = 24;
    const MAX_HISTORY_BYTES = 64e3;
    const recentTurns = withUser.turns.slice(-MAX_HISTORY_TURNS);
    let trimmedCount = withUser.turns.length - recentTurns.length;
    const formattedReversed = [];
    let histBytes = 0;
    for (let i = recentTurns.length - 1; i >= 0; i--) {
      const entry = formatTurnForHistory(recentTurns[i]);
      const entryBytes = Buffer.byteLength(entry, "utf8");
      if (histBytes + entryBytes > MAX_HISTORY_BYTES && formattedReversed.length > 0) {
        trimmedCount += i + 1;
        break;
      }
      formattedReversed.push(entry);
      histBytes += entryBytes;
    }
    const historyParts = formattedReversed.reverse();
    if (trimmedCount > 0) {
      historyParts.unshift(`_(${trimmedCount} earlier turn(s) omitted to stay within prompt budget.)_`);
    }
    const history = historyParts.join("\n\n---\n\n");
    const state = await opts.store.readState();
    const prompt = [
      "## Current Factory State Summary",
      "```json",
      JSON.stringify({ metrics: state.metrics, open_items: state.open_items.slice(0, 10), recent_runs: state.recent_runs.slice(0, 10) }, null, 2),
      "```",
      ...materializedFiles.length > 0 ? ["", "## Attached Files Available in $BSF_IN_DIR", ...materializedFiles] : [],
      "",
      `## Artifacts Output Directory`,
      `Write any files you want to deliver to the user (documents, images, videos, charts, data) into \`${artifactsDir}\` (\`$BSF_OUT_DIR/artifacts\`).`,
      "",
      "## Conversation",
      history
    ].join("\n");
    const run2 = await runHarnessSession(harness, {
      role: "chief_of_staff",
      model: config.models.chief_of_staff,
      prompt,
      systemPrompt: loadChiefPrompt(opts.repoDir),
      workspaceDir: opts.repoDir,
      homeDir,
      outDir,
      budgetUsd: remainingUsd,
      readOnly: true,
      timeoutMs: 18e4,
      forbiddenSecrets: secrets,
      extraEnv: { BSF_IN_DIR: inDir },
      onLiveEvent: (ev, s) => opts.live.pushLine(ev, chat.spent_usd + s)
    });
    const classifiedError = run2.exitCode !== 0 || !run2.finalText.trim() ? classifyHarnessError(harness.driver, `${run2.finalText}
${run2.stderr}`) : null;
    const parsed = classifiedError ? { reply: classifiedError } : run2.exitCode !== 0 && !run2.finalText.trim() ? {
      reply: `The coding tool (${harness.driver}) exited with code ${run2.exitCode}${run2.stderr.trim() ? `: ${run2.stderr.trim().slice(-400)}` : ""}. Check the workflow logs or run \`./.factory/bin/bsf harness test\`.`
    } : parseChiefReply(run2.finalText);
    const turnSpent = run2.spentUsd;
    await opts.store.recordSpend(turnSpent);
    const turnId = `t_${ulid()}`;
    const collected = collectChatArtifacts({
      outDir,
      chatId: chat.id,
      turnId,
      secrets
    });
    if (collected.uploads.length > 0) {
      await opts.store.uploadMediaFiles(collected.uploads, `chat-artifacts: ${chat.id}/${turnId}`);
    }
    let replyText = parsed.reply;
    if (collected.warnings.length > 0) {
      replyText = `${replyText}

> ${collected.warnings.join(" ")}`.trim();
    }
    let proposedDefEdit;
    let shouldAutoApplyDefEdit = false;
    if (parsed.definition_edit) {
      const check = validateDefinitionEdits({
        repoDir: opts.repoDir,
        edits: parsed.definition_edit.edits,
        policy,
        secrets
      });
      if (!check.ok) {
        replyText = `${replyText}

**Could not prepare direct factory edit:** ${check.errors.join(" ")}`.trim();
      } else {
        proposedDefEdit = {
          id: `def_${ulid().slice(0, 12).toLowerCase()}`,
          summary: parsed.definition_edit.summary,
          edits: check.resolvedEdits
        };
        shouldAutoApplyDefEdit = config.pipelines.definition.auto_merge && parsed.definition_edit.auto_apply !== false;
      }
    }
    const pills = opts.live.snapshot().tool_pills;
    const assistantTurn = {
      id: turnId,
      role: "assistant",
      actor: "chief-of-staff",
      at: (/* @__PURE__ */ new Date()).toISOString(),
      text: replyText,
      ...pills && pills.length > 0 ? { tool_summary: pills } : {},
      ...parsed.proposed_spec ? { proposed_spec: parsed.proposed_spec } : {},
      ...collected.records.length > 0 ? { artifacts: collected.records } : {},
      ...proposedDefEdit && !shouldAutoApplyDefEdit ? { proposed_definition_edit: proposedDefEdit } : {}
    };
    const nextChat = {
      ...withUser,
      updated_at: assistantTurn.at,
      spent_usd: Math.round((withUser.spent_usd + turnSpent) * 100) / 100,
      turns: [...withUser.turns, assistantTurn]
    };
    await opts.store.saveChat(nextChat);
    if (proposedDefEdit && shouldAutoApplyDefEdit) {
      await applyDefinitionEdit({
        gh: opts.gh,
        repoDir: opts.repoDir,
        store: opts.store,
        chat: nextChat,
        edit: proposedDefEdit,
        actor: opts.actor,
        secrets
      });
    }
    if (parsed.launch) {
      await launchWorkItemFromSpec({
        gh: opts.gh,
        store: opts.store,
        chat: nextChat,
        actor: opts.actor,
        spec: { version: 1, pipeline: parsed.launch.pipeline, title: parsed.launch.title, spec_markdown: parsed.launch.spec_markdown, ...parsed.launch.candidates ? { candidates: parsed.launch.candidates } : {} }
      });
    }
    if (nextChat.issue) {
      await opts.gh.send("POST", `repos/${opts.gh.repo}/issues/${nextChat.issue}/comments`, { body: replyText }).catch(() => void 0);
    }
    return nextChat;
  } finally {
    rmSync9(scratchDir, { recursive: true, force: true });
  }
}
async function runChiefOfStaff(opts) {
  const store = new FactoryStore(opts.gh);
  const config = loadFactoryConfig(opts.repoDir);
  const apiKey = opts.anthropicApiKey ?? process.env["ANTHROPIC_API_KEY"] ?? "";
  const warmMs = opts.warmMsOverride ?? config.limits.chat_warm_minutes * 6e4;
  const heartbeatMs = opts.heartbeatMsOverride ?? 3e4;
  const pollMs = opts.pollMsOverride ?? 750;
  const MAX_TRIES = 3;
  const failures = /* @__PURE__ */ new Map();
  let warm = null;
  let beating = Promise.resolve();
  const beat = () => {
    if (!warm) return beating;
    const doc = { ...warm, heartbeat_at: (/* @__PURE__ */ new Date()).toISOString(), actions_run_id: opts.actionsRunId ?? null };
    beating = beating.then(() => store.setWarmChat(doc)).catch(() => void 0);
    return beating;
  };
  const emptyChat = (id, title) => {
    const at = (/* @__PURE__ */ new Date()).toISOString();
    return { schema: "chat/1", id, title, created_at: at, updated_at: at, spent_usd: 0, turns: [] };
  };
  const handleInboxItem = async (item, maxTries) => {
    const env = item.envelope;
    if (env.kind !== "chat_turn" && env.kind !== "approve" && env.kind !== "apply_definition_edit") return;
    let consumed = false;
    const consume = async () => {
      await deleteInboxRef(opts.gh, item.ref);
      consumed = true;
    };
    try {
      if (env.kind === "approve") {
        const chat = await store.readChat(env.chat_id) ?? emptyChat(env.chat_id, env.spec.title);
        const state = await store.readState();
        const existing = state.open_items.find(
          (i) => i.chat_id === chat.id && i.title === env.spec.title && i.spec_version === env.spec.version
        );
        if (!existing) await launchWorkItemFromSpec({ gh: opts.gh, store, chat, spec: env.spec, actor: env.actor });
        await consume();
      } else if (env.kind === "apply_definition_edit") {
        const chat = await store.readChat(env.chat_id) ?? emptyChat(env.chat_id, env.edit.summary);
        const alreadyApplied = chat.turns.some(
          (t) => t.proposed_definition_edit?.id === env.edit.id && Boolean(t.proposed_definition_edit?.applied_pr || t.proposed_definition_edit?.applied_sha)
        );
        if (!alreadyApplied) {
          await applyDefinitionEdit({
            gh: opts.gh,
            repoDir: opts.repoDir,
            store,
            chat,
            edit: env.edit,
            actor: env.actor,
            secrets: apiKey ? [apiKey] : []
          });
        }
        await consume();
      } else {
        const turnLive = new LivePublisher({
          gh: opts.gh,
          id: env.chat_id,
          kind: "chat",
          chatId: env.chat_id,
          budgetUsd: config.limits.chat_thread_usd,
          debounceMs: 1e3,
          actionsRunId: opts.actionsRunId ?? null
        });
        if (warm) {
          warm = { live_ref: turnLive.refName, active_chat_id: env.chat_id };
          await beat();
        }
        try {
          await handleChatTurn({
            gh: opts.gh,
            store,
            repoDir: opts.repoDir,
            chatId: env.chat_id,
            actor: env.actor,
            text: env.text,
            ...env.title ? { title: env.title } : {},
            issue: env.issue ?? null,
            ...env.attachments ? { attachments: env.attachments } : {},
            anthropicApiKey: apiKey,
            live: turnLive,
            onUserSaved: consume
          });
        } finally {
          await turnLive.close().catch(() => void 0);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`Chat error on ${item.ref}: ${msg}
`);
      const tries = (failures.get(item.ref) ?? 0) + 1;
      failures.set(item.ref, tries);
      if (!consumed && tries < maxTries) return;
      const nowIso = (/* @__PURE__ */ new Date()).toISOString();
      const asked = env.kind === "chat_turn" ? env.text : env.kind === "approve" ? env.spec.title : env.edit.summary;
      const cur = await store.readChat(env.chat_id) ?? emptyChat(env.chat_id, asked.slice(0, 80));
      await store.saveChat({
        ...cur,
        updated_at: nowIso,
        turns: [
          ...cur.turns,
          {
            id: `t_${ulid()}`,
            role: "assistant",
            actor: "chief-of-staff",
            at: nowIso,
            text: `Something went wrong: ${msg.slice(0, 300)}

You asked: "${asked.slice(0, 500)}". Please send it again.`
          }
        ]
      });
      if (!consumed) await consume();
    }
  };
  if (opts.mode !== "warm") {
    if (opts.mode === "turn" && opts.messageText && opts.chatId) {
      const live2 = new LivePublisher({
        gh: opts.gh,
        id: opts.chatId,
        kind: "chat",
        chatId: opts.chatId,
        budgetUsd: config.limits.chat_thread_usd,
        debounceMs: 1500,
        actionsRunId: opts.actionsRunId ?? null
      });
      try {
        await handleChatTurn({
          gh: opts.gh,
          store,
          repoDir: opts.repoDir,
          chatId: opts.chatId,
          actor: opts.actor,
          text: opts.messageText,
          issue: opts.issueNumber ?? null,
          anthropicApiKey: apiKey,
          live: live2
        });
      } finally {
        await live2.close().catch(() => void 0);
      }
      return;
    }
    const kind = opts.mode === "turn" ? "chat_turn" : opts.mode === "approve" ? "approve" : "apply_definition_edit";
    if (opts.mode === "turn" && !opts.inboxId) return;
    const envelopes = await pollInboxEnvelopes(opts.gh);
    const match2 = envelopes.find((e) => e.envelope.kind === kind && (!opts.inboxId || e.envelope.id === opts.inboxId));
    if (match2) await handleInboxItem(match2, 1);
    return;
  }
  const openChatId = opts.chatId && /^chat_[0-9A-Za-z_-]{4,40}$/.test(opts.chatId) ? opts.chatId : null;
  const streamId = opts.chatId ?? `warm_${ulid().slice(0, 10).toLowerCase()}`;
  const live = new LivePublisher({
    gh: opts.gh,
    id: streamId,
    kind: "chat",
    chatId: openChatId,
    budgetUsd: config.limits.chat_thread_usd,
    debounceMs: 1500,
    actionsRunId: opts.actionsRunId ?? null
  });
  let timer;
  try {
    warm = { live_ref: live.refName, active_chat_id: openChatId };
    await beat();
    timer = setInterval(() => void beat(), heartbeatMs);
    let lastActivity = Date.now();
    while (Date.now() - lastActivity < warmMs) {
      const items = await pollInboxEnvelopes(opts.gh);
      for (const item of items) {
        if (!["chat_turn", "approve", "apply_definition_edit"].includes(item.envelope.kind)) continue;
        await handleInboxItem(item, MAX_TRIES);
        lastActivity = Date.now();
      }
      await new Promise((r) => setTimeout(r, pollMs));
    }
  } finally {
    if (timer) clearInterval(timer);
    warm = null;
    await beating;
    await store.setWarmChat(null).catch(() => void 0);
    await live.close().catch(() => void 0);
  }
}

// src/commands/check-local.ts
import { execFileSync as execFileSync5 } from "node:child_process";
function changedFilesFromGit(repoDir) {
  try {
    const out = execFileSync5("git", ["diff", "--name-only", "HEAD"], { cwd: repoDir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const untracked = execFileSync5("git", ["ls-files", "--others", "--exclude-standard"], { cwd: repoDir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return [...new Set([...out.split(/\r?\n/), ...untracked.split(/\r?\n/)].filter(Boolean))];
  } catch {
    return [];
  }
}
async function runCheckLocal(opts) {
  const changed = changedFilesFromGit(opts.repoDir);
  const recipe = loadSandboxRecipe(opts.repoDir);
  const guardrails = loadGuardrails(opts.repoDir);
  const supervisor = new SandboxSupervisor(opts.repoDir, recipe, parseSandboxSecretsEnv(process.env["FACTORY_SANDBOX_ENV"]));
  const lines = [];
  let ok = true;
  const checks = await supervisor.runChecks(opts.repoDir);
  for (const r of checks.results) {
    lines.push(`${r.result.code === 0 ? "PASS" : "FAIL"}  check:${r.check.name}${r.flaky ? " (passed on rerun)" : ""}`);
    if (r.result.code !== 0) {
      ok = false;
      lines.push((r.result.stderr || r.result.stdout).trim().slice(0, 800));
    }
  }
  const staticRes = await runStaticGuardrails(opts.repoDir, changed, guardrails, supervisor.sandboxEnv, supervisor.secrets);
  for (const f of staticRes.failures) {
    ok = false;
    lines.push(`FAIL  static:${f.id} (${f.title})
${f.detail}`);
  }
  if (staticRes.ok) lines.push("PASS  guardrails:static");
  const formalRes = await runFormalGuardrails(opts.repoDir, changed, guardrails, supervisor.sandboxEnv, supervisor.secrets);
  for (const f of formalRes.failures) {
    ok = false;
    lines.push(`FAIL  formal:${f.id} (${f.title})
${f.detail}`);
  }
  if (formalRes.ok && formalRes.ran > 0) lines.push(`PASS  guardrails:formal (${formalRes.ran})`);
  if (opts.includeProse) {
    const cfg = loadFactoryConfig(opts.repoDir);
    const harness = resolveHarness(cfg, process.env, opts.anthropicApiKey);
    if (hasHarnessAuth(harness)) {
      const proseRes = await runProseGuardrails({ repoDir: opts.repoDir, changedFiles: changed, list: guardrails, harness, model: cfg.models.prose });
      for (const f of proseRes.failures) {
        ok = false;
        lines.push(`FAIL  prose:${f.id} (${f.title})
${f.detail}`);
      }
      if (proseRes.ok && proseRes.ran > 0) lines.push(`PASS  guardrails:prose (${proseRes.ran})`);
    } else lines.push("SKIP  guardrails:prose (run ./.factory/bin/bsf connect to enable)");
  }
  return { ok, summary: lines.join("\n") };
}

// src/commands/connect.ts
var import_yaml4 = __toESM(require_dist2(), 1);
import { execFileSync as execFileSync6 } from "node:child_process";
import { existsSync as existsSync12, readFileSync as readFileSync11, writeFileSync as writeFileSync12 } from "node:fs";
import { homedir as homedir3 } from "node:os";
import { join as join19 } from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
function isRepoPublic(repo, cwd) {
  try {
    const args = ["repo", "view", ...repo ? [repo] : [], "--json", "isPrivate", "-q", ".isPrivate"];
    const out = execFileSync6("gh", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 1e4 }).trim();
    if (out === "true") return false;
    if (out === "false") return true;
  } catch {
  }
  return null;
}
function setGitHubSecret(name, value, repo, cwd) {
  const args = ["secret", "set", name, ...repo ? ["-R", repo] : []];
  execFileSync6("gh", args, { cwd, input: value, stdio: ["pipe", "inherit", "inherit"], timeout: 2e4 });
}
function setGitHubVar(name, value, repo, cwd) {
  const args = ["variable", "set", name, "--body", value, ...repo ? ["-R", repo] : []];
  execFileSync6("gh", args, { cwd, stdio: ["ignore", "inherit", "inherit"], timeout: 2e4 });
}
function writeHarnessToFactoryYaml(repoDir, harness, models) {
  const path2 = join19(repoDir, ".factory", "definition", "factory.yaml");
  if (!existsSync12(path2)) return;
  const doc = import_yaml4.default.parse(readFileSync11(path2, "utf8"));
  doc["harness"] = {
    driver: harness.driver,
    auth: harness.auth,
    ...harness.provider ? { provider: harness.provider } : {},
    ...harness.base_url ? { base_url: harness.base_url } : {},
    ...harness.max_ai_credits ? { max_ai_credits: harness.max_ai_credits } : {}
  };
  if (models) doc["models"] = models;
  writeFileSync12(path2, import_yaml4.default.stringify(doc), "utf8");
}
function enableCopilotPermissionInWorkflows(repoDir) {
  for (const wf of ["factory-work.yml", "factory-chat.yml", "factory-check.yml"]) {
    const p = join19(repoDir, ".github", "workflows", wf);
    if (!existsSync12(p)) continue;
    const raw = readFileSync11(p, "utf8");
    if (raw.includes("copilot-requests:")) continue;
    const updated = raw.replace(/^permissions:\r?\n(\s+contents:\s*read)/m, "permissions:\n$1\n  copilot-requests: write");
    if (updated !== raw) writeFileSync12(p, updated, "utf8");
  }
}
function readLocalCodexAuthB64(home = homedir3()) {
  const codexHome = process.env["CODEX_HOME"] ?? join19(home, ".codex");
  const authPath = join19(codexHome, "auth.json");
  if (!existsSync12(authPath)) return null;
  return Buffer.from(readFileSync11(authPath, "utf8"), "utf8").toString("base64");
}
function resolveLocalClaudeSubscriptionAuth() {
  const fromEnv = process.env["CLAUDE_CODE_OAUTH_TOKEN"]?.trim();
  if (fromEnv && fromEnv.startsWith("sk-ant-oat")) return fromEnv;
  return null;
}
function hasRemoteSecret(name, repo, cwd) {
  try {
    const args = ["secret", "list", ...repo ? ["--repo", repo] : []];
    const out = execFileSync6("gh", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return new RegExp(`^${name}\\b`, "m").test(out);
  } catch {
    return false;
  }
}
function isRepoOwnedByOrg(repo, cwd) {
  try {
    const args = repo ? ["api", `repos/${repo}`, "--jq", ".owner.type"] : ["repo", "view", "--json", "owner", "-q", ".owner.__typename"];
    const out = execFileSync6("gh", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (/organization/i.test(out)) return true;
    if (/user/i.test(out)) return false;
    return null;
  } catch {
    return null;
  }
}
async function runHarnessSmokeTest(repoDir, overrideSecret) {
  const cfg = loadFactoryConfig(repoDir);
  const resolved = resolveHarness(cfg, process.env, overrideSecret);
  try {
    const reply = await runOneShotText(resolved, {
      systemPrompt: "Reply with exactly: OK",
      userPrompt: "Ping",
      model: cfg.models.prose || cfg.models.chief_of_staff,
      maxTokens: 16,
      timeoutMs: 45e3,
      cwd: repoDir
    });
    const trimmed = reply.trim();
    if (!trimmed || /issue with the selected model|model.*not found|invalid.*model/i.test(trimmed)) {
      return { ok: false, message: `Harness smoke test failed (${resolved.label}): ${trimmed.slice(0, 160) || "empty response"}` };
    }
    return { ok: true, message: `Harness smoke test passed (${resolved.label}): ${trimmed.slice(0, 60)}` };
  } catch (err) {
    return { ok: false, message: `Harness smoke test failed (${resolved.label}): ${err.message}` };
  }
}
async function runConnectCommand(opts) {
  const detected = detectLocalHarnesses();
  if (opts.detectOnly) {
    stdout.write(`${JSON.stringify({ primary: detected[0] ?? null, detected, providers: PROVIDER_PRESETS.map((p) => ({ id: p.id, label: p.label, driver: p.defaultDriver, envVar: p.envVar })) }, null, 2)}
`);
    return;
  }
  if (opts.refresh) {
    const cfg = loadFactoryConfig(opts.repoDir);
    const resolved = resolveHarness(cfg);
    if (resolved.driver === "codex" && resolved.auth === "subscription") {
      const b64 = readLocalCodexAuthB64();
      if (!b64) throw new Error("No ~/.codex/auth.json found. Run `codex login` locally first, then re-run `bsf connect --refresh`.");
      if (!opts.skipSecretUpload) setGitHubSecret("FACTORY_HARNESS_AUTH", b64, opts.repo, opts.repoDir);
      stdout.write("Refreshed Codex auth.json and uploaded FACTORY_HARNESS_AUTH.\n");
      return;
    }
    if (resolved.driver === "claude-code" && resolved.auth === "subscription") {
      const tok = resolveLocalClaudeSubscriptionAuth();
      if (!tok) {
        throw new Error(
          "Set CLAUDE_CODE_OAUTH_TOKEN to a 1-year token from `claude setup-token` (run in your terminal), or upload it directly with `gh secret set FACTORY_HARNESS_AUTH`."
        );
      }
      if (!opts.skipSecretUpload) setGitHubSecret("FACTORY_HARNESS_AUTH", tok, opts.repo, opts.repoDir);
      stdout.write("Uploaded 1-year Claude Code setup token to FACTORY_HARNESS_AUTH.\n");
      return;
    }
    stdout.write(`Current harness (${resolved.label}) does not use a refreshable OAuth token. Run \`bsf connect\` to reconfigure.
`);
    return;
  }
  let driver = opts.driver;
  let auth = opts.auth;
  let provider = opts.provider;
  let baseUrl = opts.baseUrl;
  let secretValue = opts.apiKey ?? "";
  const rl = stdin.isTTY && !driver ? createInterface({ input: stdin, output: stdout }) : null;
  try {
    const primary = primaryDetectedHarness();
    if (!driver && rl) {
      if (primary && primary.supportedNative) {
        const answer = (await rl.question(`I see you're running ${primary.label} (${primary.detail}). Use ${primary.label} to run your Cloud Factory? [Y/n] `)).trim().toLowerCase();
        if (answer === "" || answer === "y" || answer === "yes") {
          driver = primary.id;
        }
      } else if (primary && !primary.supportedNative) {
        stdout.write(`Detected ${primary.label}. It doesn't support cloud subscription auth directly \u2014 pick an API-key provider below.
`);
      }
      if (!driver) {
        stdout.write("\nChoose a provider for your Cloud Factory (16 supported):\n");
        PROVIDER_PRESETS.forEach((p, idx) => {
          stdout.write(`  ${String(idx + 1).padStart(2, " ")}. ${p.label}
`);
        });
        const pickRaw = (await rl.question("\nEnter number (1-16) or provider id [1]: ")).trim();
        const pickNum = Number(pickRaw || "1");
        const preset2 = Number.isInteger(pickNum) && pickNum >= 1 && pickNum <= PROVIDER_PRESETS.length ? PROVIDER_PRESETS[pickNum - 1] : findProviderPreset(pickRaw) ?? PROVIDER_PRESETS[0];
        driver = preset2.defaultDriver;
        provider = preset2.id;
        auth = preset2.defaultDriver === "copilot" ? "github_token" : "api_key";
        if (preset2.requiresBaseUrl && !baseUrl) {
          baseUrl = (await rl.question(`Enter base URL for ${preset2.label}: `)).trim();
        }
      }
    }
    if (!driver) {
      const preset2 = findProviderPreset(provider) ?? PROVIDER_PRESETS[0];
      driver = preset2.defaultDriver;
      provider = preset2.id;
      auth = auth ?? (driver === "copilot" ? "github_token" : "api_key");
    }
    provider = provider ?? defaultProviderForDriver(driver);
    const preset = findProviderPreset(provider);
    const repoIsPublic = isRepoPublic(opts.repo, opts.repoDir);
    if (!auth) {
      if (driver === "copilot") {
        auth = "github_token";
      } else if (driver === "antigravity") {
        if (rl) {
          const modeAns = (await rl.question("Run Antigravity on (1) your own machine/server (uses Google AI Pro subscription, $0 extra) or (2) GitHub Cloud (uses GEMINI_API_KEY, free tier ok)? [1/2] ")).trim();
          auth = modeAns === "2" ? "api_key" : "self_hosted";
        } else {
          auth = secretValue ? "api_key" : "self_hosted";
        }
      } else if (driver === "claude-code" || driver === "codex") {
        if (repoIsPublic && !opts.allowPublicSubscription) {
          stdout.write("Warning: this repository is public. Consumer subscriptions are single-user only; using an API key (or GitHub Copilot) is recommended for public repos.\n");
          auth = "api_key";
        } else {
          auth = "subscription";
        }
      } else {
        auth = "api_key";
      }
    }
    if (auth === "subscription" && driver === "claude-code" && !secretValue) {
      secretValue = resolveLocalClaudeSubscriptionAuth() ?? "";
      if (!secretValue && rl) {
        secretValue = (await rl.question("Paste your Claude Code OAuth token (from `claude setup-token`): ")).trim();
      }
    } else if (auth === "subscription" && driver === "codex" && !secretValue) {
      secretValue = readLocalCodexAuthB64() ?? "";
      if (!secretValue) {
        throw new Error("Could not find ~/.codex/auth.json. Run `codex login` locally first, then re-run `./.factory/bin/bsf connect`.");
      }
    } else if (auth === "api_key" && !secretValue) {
      const envVar = preset?.envVar ?? "OPENAI_API_KEY";
      secretValue = process.env[envVar] ?? "";
      if (!secretValue && rl) {
        stdout.write(`Get a key at: ${preset?.docsUrl ?? "your provider dashboard"}
`);
        secretValue = (await rl.question(`Paste your ${envVar}: `)).trim();
      }
    }
    const remoteSecretAlreadySet = !opts.skipSecretUpload && hasRemoteSecret("FACTORY_HARNESS_AUTH", opts.repo, opts.repoDir);
    if ((auth === "subscription" || auth === "api_key") && !secretValue && !remoteSecretAlreadySet) {
      if (driver === "claude-code" && auth === "subscription") {
        throw new Error(
          "Claude Code cloud auth requires a 1-year token from `claude setup-token` (never the laptop's temporary ~/.claude/.credentials.json, which revokes when your laptop refreshes). Run `claude setup-token` in your terminal, then either run `gh secret set FACTORY_HARNESS_AUTH` or pass it via CLAUDE_CODE_OAUTH_TOKEN / --api-key and re-run `./.factory/bin/bsf connect --driver claude-code --auth subscription`."
        );
      }
      throw new Error(
        `Missing required credential for ${driver} (${auth}). No GitHub secret was uploaded and factory.yaml was not modified. Provide the credential and re-run \`./.factory/bin/bsf connect\`.`
      );
    }
    const harnessConfig = {
      driver,
      auth,
      provider,
      ...baseUrl ? { base_url: baseUrl } : {},
      ...driver === "copilot" ? { max_ai_credits: 50 } : {}
    };
    writeHarnessToFactoryYaml(opts.repoDir, harnessConfig, preset?.defaultModels);
    if (driver === "copilot") {
      enableCopilotPermissionInWorkflows(opts.repoDir);
      const isOrg = isRepoOwnedByOrg(opts.repo, opts.repoDir);
      const copilotPat = secretValue || process.env["COPILOT_GITHUB_TOKEN"]?.trim() || "";
      if (copilotPat && !opts.skipSecretUpload) {
        setGitHubSecret("FACTORY_HARNESS_AUTH", copilotPat, opts.repo, opts.repoDir);
        stdout.write("Configured GitHub Copilot CLI with fine-grained PAT (COPILOT_GITHUB_TOKEN via FACTORY_HARNESS_AUTH).\n");
      } else if (isOrg === false) {
        stdout.write("Configured GitHub Copilot CLI workflows. Note: on personal (non-org) repositories, Copilot CLI requires a fine-grained PAT with the `Copilot Requests` permission saved in FACTORY_HARNESS_AUTH (pass via --api-key or COPILOT_GITHUB_TOKEN).\n");
      } else {
        stdout.write("Configured GitHub Copilot CLI (zero secrets needed on org repos with Copilot CLI org billing enabled \u2014 uses GITHUB_TOKEN with copilot-requests: write).\n");
      }
    } else if (auth === "self_hosted") {
      if (!opts.skipSecretUpload) {
        try {
          setGitHubVar("FACTORY_RUNS_ON", '["self-hosted","factory"]', opts.repo, opts.repoDir);
        } catch {
        }
      }
      stdout.write('Configured self-hosted runner mode (FACTORY_RUNS_ON=["self-hosted","factory"]) for local Antigravity subscription.\n');
    } else if (secretValue && !opts.skipSecretUpload) {
      setGitHubSecret("FACTORY_HARNESS_AUTH", secretValue, opts.repo, opts.repoDir);
      stdout.write(`Uploaded FACTORY_HARNESS_AUTH for ${driver} (${provider}, ${auth}).
`);
      if (driver === "codex" && auth === "subscription") {
        stdout.write("Tip: For zero-collision Codex cloud runs, mint a dedicated login with `CODEX_HOME=/tmp/bsf-codex codex login --device-auth` so your laptop never collides with GitHub Actions; rotated refresh tokens are written back automatically when the Factory App has `secrets: write`.\n");
      }
    }
    if (!opts.skipSmokeTest && (secretValue || auth === "github_token" || auth === "self_hosted")) {
      const drv = getHarnessDriver(driver);
      if (!isHarnessBinaryInstalled(drv.binaryName)) {
        stdout.write(`Note: \`${drv.binaryName}\` is not installed on this machine, so the local smoke test was skipped. The cloud-runner setup-proof job will install and smoke-test it on GitHub Actions.
`);
      } else {
        const smoke = await runHarnessSmokeTest(opts.repoDir, secretValue || void 0);
        stdout.write(`${smoke.message}
`);
        if (!smoke.ok) {
          throw new Error(
            `${smoke.message}
Fix the model name in .factory/definition/factory.yaml (if it is a model error) or check your credentials, then re-run \`./.factory/bin/bsf harness test\`.`
          );
        }
      }
    }
  } finally {
    rl?.close();
  }
}

// src/commands/check-pr.ts
var KNOWN_PIPELINES = /* @__PURE__ */ new Set(["product_work", "gardening", "hardening", "definition", "conflict"]);
async function runCheckPrPolicy(opts) {
  const policy = loadPolicyConfig(opts.repoDir);
  let pipeline = opts.pipeline;
  if (!pipeline) {
    try {
      const pr = await opts.gh.get(`repos/${opts.gh.repo}/pulls/${opts.prNumber}`);
      const ref = pr.head?.ref ?? "";
      const match2 = /^factory\/([^/]+)\//.exec(ref);
      if (match2?.[1] && KNOWN_PIPELINES.has(match2[1])) {
        pipeline = match2[1];
      } else if (!ref.startsWith("factory/")) {
        return { ok: true, violations: [] };
      }
    } catch {
    }
  }
  const files = await opts.gh.get(`repos/${opts.gh.repo}/pulls/${opts.prNumber}/files?per_page=100`);
  return checkDiffPolicy(files.map((f) => f.filename), pipeline ?? "product_work", policy);
}
async function runCheckPrClear(opts) {
  const store = new FactoryStore(opts.gh);
  const state = await store.readState();
  const matchedRun = state.recent_runs.find((r) => r.pr === opts.prNumber && r.outcome === "passed");
  if (matchedRun) {
    const fullRun = await store.readRun(matchedRun.id);
    if (fullRun && fullRun.head_sha === opts.headSha && fullRun.outcome === "passed") {
      await postClearCheck(opts.gh, opts.headSha, true, `Verified by Factory run ${fullRun.id}`);
      return { ok: true, fastPath: true, summary: `Fast-path clear: SHA ${opts.headSha.slice(0, 7)} verified by ${fullRun.id}.` };
    }
  }
  const files = await opts.gh.get(`repos/${opts.gh.repo}/pulls/${opts.prNumber}/files?per_page=100`);
  const changed = files.map((f) => f.filename);
  const supervisor = new SandboxSupervisor(opts.repoDir, loadSandboxRecipe(opts.repoDir), parseSandboxSecretsEnv(process.env["FACTORY_SANDBOX_ENV"]));
  const guardrails = loadGuardrails(opts.repoDir);
  try {
    await supervisor.runSetup();
    await supervisor.startServices();
    const checks = await supervisor.runChecks(opts.repoDir);
    const staticRes = await runStaticGuardrails(opts.repoDir, changed, guardrails, supervisor.sandboxEnv, supervisor.secrets);
    const formalRes = await runFormalGuardrails(opts.repoDir, changed, guardrails, supervisor.sandboxEnv, supervisor.secrets);
    let proseOk = true;
    const proseFailures = [];
    const cfg = loadFactoryConfig(opts.repoDir);
    const harness = resolveHarness(cfg, process.env, opts.anthropicApiKey);
    if (hasHarnessAuth(harness)) {
      const proseRes = await runProseGuardrails({ repoDir: opts.repoDir, changedFiles: changed, list: guardrails, harness, model: cfg.models.prose });
      proseOk = proseRes.ok;
      for (const f of proseRes.failures) proseFailures.push(`Prose guardrail \`${f.id}\`: ${f.detail}`);
    }
    const ok = checks.ok && staticRes.ok && formalRes.ok && proseOk;
    const reasons = [];
    for (const r of checks.results.filter((x) => x.result.code !== 0)) {
      reasons.push(`Check \`${r.check.name}\` failed: ${(r.result.stderr || r.result.stdout).slice(0, 400)}`);
    }
    for (const f of [...staticRes.failures, ...formalRes.failures]) {
      reasons.push(`Guardrail \`${f.id}\` (${f.title}): ${f.detail.slice(0, 400)}`);
    }
    reasons.push(...proseFailures);
    const summary = ok ? "All static, formal, and prose checks passed." : reasons.join("\n\n") || "One or more factory checks failed.";
    await postClearCheck(opts.gh, opts.headSha, ok, summary);
    return { ok, fastPath: false, summary };
  } finally {
    await supervisor.stopAll();
  }
}
async function postClearCheck(gh, headSha, ok, summary) {
  try {
    await gh.send("POST", `repos/${gh.repo}/check-runs`, {
      name: "Factory-Clear",
      head_sha: headSha,
      status: "completed",
      conclusion: ok ? "success" : "failure",
      completed_at: (/* @__PURE__ */ new Date()).toISOString(),
      output: { title: ok ? "Factory-Clear passed" : "Factory-Clear failed", summary }
    });
  } catch {
  }
}
async function handlePrReviewRevision(opts) {
  const store = new FactoryStore(opts.gh);
  const state = await store.readState();
  const item = state.open_items.find((i) => i.pr === opts.prNumber);
  if (!item) return { dispatched: false, reason: "PR is not a Factory work item." };
  await store.data.updateAll(async () => {
    const cur = await store.data.readJson("hooks/said.json");
    const nextSaid = {
      ...cur?.last_hardened_at ? { last_hardened_at: cur.last_hardened_at } : {},
      records: [...cur?.records ?? [], { at: (/* @__PURE__ */ new Date()).toISOString(), by: opts.reviewer, kind: "pr_review", pr: opts.prNumber, text: opts.reviewBody.slice(0, 2e3) }].slice(-200)
    };
    const nextFeedback = {
      pr: opts.prNumber,
      reviewer: opts.reviewer,
      feedback: opts.reviewBody.slice(0, 8e3),
      at: (/* @__PURE__ */ new Date()).toISOString()
    };
    return {
      changes: [
        { path: "hooks/said.json", content: `${JSON.stringify(nextSaid, null, 2)}
` },
        { path: `feedback/${item.id}.json`, content: `${JSON.stringify(nextFeedback, null, 2)}
` }
      ],
      result: void 0
    };
  }, `hooks: record PR #${opts.prNumber} review`);
  await opts.gh.send("POST", `repos/${opts.gh.repo}/actions/workflows/factory-work.yml/dispatches`, {
    ref: opts.defaultBranch,
    inputs: { work_item: item.id, pipeline: item.pipeline, mode: "pr-revision" }
  });
  return { dispatched: true, reason: `Dispatched pr-revision for ${item.id} (PR #${opts.prNumber}).` };
}
async function handleMainlineCiFailure(opts) {
  if (/^factory-/i.test(opts.suiteName)) return { created: false };
  const store = new FactoryStore(opts.gh);
  const state = await store.readState();
  const title = `Fix failing CI check: ${opts.suiteName}`;
  if (state.open_items.some((i) => i.title === title && i.status !== "merged" && i.status !== "dropped")) return { created: false };
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const id = `wi_${ulid()}`;
  const item = {
    schema: "work-item/2",
    id,
    pipeline: "product_work",
    status: "queued",
    title,
    issue: null,
    pr: null,
    branch: null,
    spec_markdown: `Mainline CI suite **${opts.suiteName}** failed on commit \`${opts.headSha}\`. Diagnose and fix the root cause.`,
    spec_version: 1,
    agreed_at: now,
    attempts: 0,
    spent_usd: 0,
    blocked_reason: null,
    waiting: null,
    created_at: now,
    updated_at: now
  };
  await store.saveWorkAndRun(item);
  await opts.gh.send("POST", `repos/${opts.gh.repo}/actions/workflows/factory-work.yml/dispatches`, {
    ref: opts.defaultBranch,
    inputs: { work_item: id, pipeline: "product_work", mode: "standard" }
  });
  return { created: true, workItemId: id };
}
async function handleMainlinePush(opts) {
  const store = new FactoryStore(opts.gh);
  const state = await store.readState();
  const openWithPr = state.open_items.filter((i) => i.pr !== null && i.status !== "merged" && i.status !== "dropped");
  const syncedMerged = [];
  const conflictDispatched = [];
  const now = (/* @__PURE__ */ new Date()).toISOString();
  for (const item of openWithPr) {
    const prNum = item.pr;
    let pr;
    try {
      pr = await opts.gh.get(`repos/${opts.gh.repo}/pulls/${prNum}`);
    } catch {
      continue;
    }
    if (pr.merged === true || pr.state === "closed") {
      await store.saveWorkAndRun({
        ...item,
        status: pr.merged ? "merged" : "dropped",
        updated_at: now
      });
      if (pr.merged) syncedMerged.push(prNum);
      continue;
    }
    const isDirty = pr.mergeable === false || pr.mergeable_state === "dirty";
    if (!isDirty) continue;
    const conflictTitle = `Resolve merge conflicts on PR #${prNum}: ${item.title}`;
    const alreadyQueued = state.open_items.some(
      (x) => x.pipeline === "conflict" && x.pr === prNum && (x.status === "queued" || x.status === "running")
    );
    if (alreadyQueued) continue;
    const id = `wi_${ulid()}`;
    const conflictItem = {
      schema: "work-item/2",
      id,
      pipeline: "conflict",
      status: "queued",
      title: conflictTitle,
      ...item.chat_id ? { chat_id: item.chat_id } : {},
      issue: item.issue,
      pr: prNum,
      branch: pr.head?.ref ?? item.branch,
      spec_markdown: [
        `PR #${prNum} (\`${pr.head?.ref ?? item.branch ?? ""}\`) now has merge conflicts with \`${opts.defaultBranch}\`.`,
        `Merge \`origin/${opts.defaultBranch}\` into the PR branch, resolve all conflicts cleanly without losing either side's intent, and verify everything passes.`,
        "",
        "## Original Spec",
        item.spec_markdown
      ].join("\n"),
      spec_version: 1,
      agreed_at: now,
      attempts: 0,
      spent_usd: 0,
      blocked_reason: null,
      waiting: null,
      created_at: now,
      updated_at: now
    };
    await store.saveWorkAndRun(conflictItem);
    await opts.gh.send("POST", `repos/${opts.gh.repo}/actions/workflows/factory-work.yml/dispatches`, {
      ref: opts.defaultBranch,
      inputs: { work_item: id, pipeline: "conflict", mode: "standard" }
    });
    conflictDispatched.push(prNum);
  }
  return { syncedMerged, conflictDispatched };
}

// src/commands/schedule.ts
import { existsSync as existsSync13, readFileSync as readFileSync12 } from "node:fs";
import { join as join20 } from "node:path";
function readTrustedFactoryRepo(repoDir) {
  const wf = join20(repoDir, ".github", "workflows", "factory-schedule.yml");
  if (!existsSync13(wf)) return null;
  const m = /FACTORY_REPOSITORY:\s*([\w.-]+\/[\w.-]+)/.exec(readFileSync12(wf, "utf8"));
  return m?.[1] ?? null;
}
async function runScheduleJob(opts) {
  const store = new FactoryStore(opts.gh);
  const config = loadFactoryConfig(opts.repoDir);
  const state = await store.readState();
  if (opts.job === "upgrade") {
    const trusted = readTrustedFactoryRepo(opts.repoDir);
    return { status: trusted ? `checked trusted release source ${trusted}` : "skipped: FACTORY_REPOSITORY not found" };
  }
  if (opts.job === "garden") {
    if (state.open_items.some((i) => i.pipeline === "gardening" && (i.status === "queued" || i.status === "running"))) {
      return { status: "skipped: gardening run already active" };
    }
    const now2 = (/* @__PURE__ */ new Date()).toISOString();
    const id2 = `wi_${ulid()}`;
    const item2 = {
      schema: "work-item/2",
      id: id2,
      pipeline: "gardening",
      status: "queued",
      title: "Scheduled codebase tidy",
      issue: null,
      pr: null,
      branch: null,
      spec_markdown: `Inspect up to ${config.limits.files_per_tidy_pr} recently changed files for dead code or guardrail drift and clean them up safely.`,
      spec_version: 1,
      agreed_at: now2,
      attempts: 0,
      spent_usd: 0,
      blocked_reason: null,
      waiting: null,
      created_at: now2,
      updated_at: now2
    };
    await store.saveWorkAndRun(item2);
    await opts.gh.send("POST", `repos/${opts.gh.repo}/actions/workflows/factory-work.yml/dispatches`, {
      ref: opts.defaultBranch,
      inputs: { work_item: id2, pipeline: "gardening", mode: "standard" }
    });
    return { status: `dispatched gardening item ${id2}`, workItemId: id2 };
  }
  await reapStaleLiveRefs(opts.gh).catch(() => 0);
  if (state.open_items.some((i) => i.pipeline === "hardening" && (i.status === "queued" || i.status === "running"))) {
    return { status: "skipped: hardening run already active" };
  }
  const said = await store.data.readJson("hooks/said.json");
  const watermark = said?.last_hardened_at ?? "";
  const signals = (said?.records ?? []).filter((s) => !watermark || !s.at || s.at > watermark);
  const failedRuns = state.recent_runs.filter((r) => (r.outcome === "failed" || r.outcome === "blocked") && (!watermark || r.started_at > watermark)).slice(0, 5);
  if (signals.length === 0 && failedRuns.length === 0) return { status: "skipped: no new hardening signals" };
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const id = `wi_${ulid()}`;
  const item = {
    schema: "work-item/2",
    id,
    pipeline: "hardening",
    status: "queued",
    title: "Scheduled hardening guardrail pass",
    issue: null,
    pr: null,
    branch: null,
    spec_markdown: [
      "Review recurring feedback/failure signals below and turn generalizable lessons into path-glob guardrails in `.factory/guardrails/guardrails.yaml` (run `bsf guardrails sync`).",
      "",
      "## Signals",
      ...signals.slice(-15).map((s) => `- (${s.kind ?? "feedback"}) ${s.text ?? ""}`),
      ...failedRuns.map((r) => `- Recent ${r.outcome} run ${r.id}: ${r.title}`)
    ].join("\n"),
    spec_version: 1,
    agreed_at: now,
    attempts: 0,
    spent_usd: 0,
    blocked_reason: null,
    waiting: null,
    created_at: now,
    updated_at: now
  };
  await store.saveWorkAndRun(item);
  await store.data.updateJson(
    "hooks/said.json",
    (cur) => ({ next: { records: cur?.records ?? [], last_hardened_at: now }, result: void 0 }),
    `hardening: watermark ${now}`
  ).catch(() => void 0);
  await opts.gh.send("POST", `repos/${opts.gh.repo}/actions/workflows/factory-work.yml/dispatches`, {
    ref: opts.defaultBranch,
    inputs: { work_item: id, pipeline: "hardening", mode: "standard" }
  });
  return { status: `dispatched hardening item ${id}`, workItemId: id };
}

// src/chat/issue-event.ts
import { readFileSync as readFileSync13 } from "node:fs";
function readIssueEvent(env, policy) {
  const name = env["GITHUB_EVENT_NAME"];
  if (name !== "issues" && name !== "issue_comment") return null;
  const file = env["GITHUB_EVENT_PATH"];
  if (!file) return { skip: "The event details are missing." };
  const payload = JSON.parse(readFileSync13(file, "utf8"));
  if (payload.issue?.pull_request) return { skip: "Pull request comments are handled by the review flow." };
  const wanted = name === "issues" ? "opened" : "created";
  if (payload.action !== wanted) return { skip: `Nothing to answer for a "${payload.action}" event.` };
  const source = name === "issues" ? payload.issue : payload.comment;
  if (source?.user?.type === "Bot") return { skip: "Bots are not answered." };
  const trusted = policy.trust.associations;
  if (!source?.author_association || !trusted.includes(source.author_association)) {
    return { skip: "The author is not one of the people this factory takes requests from." };
  }
  const message = (source.body || payload.issue?.title || "").trim();
  return message ? { message } : { skip: "The message is empty." };
}

// src/local/memex-sync.ts
import { execFileSync as execFileSync7 } from "node:child_process";
import { chmodSync as chmodSync3, existsSync as existsSync16, mkdirSync as mkdirSync12, readFileSync as readFileSync15, writeFileSync as writeFileSync15 } from "node:fs";
import { homedir as homedir6 } from "node:os";
import { dirname as dirname4, join as join23, resolve as resolve3 } from "node:path";

// src/commands/local-hook.ts
import { createHash } from "node:crypto";
import { appendFileSync as appendFileSync3, existsSync as existsSync14, mkdirSync as mkdirSync10, readFileSync as readFileSync14, rmSync as rmSync10, statSync as statSync3, writeFileSync as writeFileSync13 } from "node:fs";
import { homedir as homedir4 } from "node:os";
import { dirname as dirname3, join as join21 } from "node:path";

// src/commands/corrections.ts
function redact(text) {
  return text.replace(/\b(sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16})\b/g, "[redacted]").replace(/-----BEGIN [A-Z ]+PRIVATE KEY-----[\s\S]*?-----END [A-Z ]+PRIVATE KEY-----/g, "[redacted-key]");
}
function scoreCorrection(text) {
  const t = text.trim();
  if (t.length < 8) return { confidence: 0, signals: [] };
  let confidence = 0;
  const signals = [];
  if (/\b(?:no[,.!\s]|wrong|incorrect|don'?t|do not|never|always|instead|stop|avoid|must not|should not)\b/i.test(t)) {
    confidence += 0.45;
    signals.push("negation_or_directive");
  }
  if (/\b(?:use|keep|put|make|write|handle|return|check|test|run)\b/i.test(t)) {
    confidence += 0.25;
    signals.push("action_verb");
  }
  if (/\b(?:rule|guardrail|convention|pattern|every time|from now on|in this repo)\b/i.test(t)) {
    confidence += 0.35;
    signals.push("standing_rule");
  }
  return { confidence: Math.min(1, confidence), signals };
}
var APPROVAL = /^(?![\s\S]*\b(?:but|however|except|although|please|should|needs?|must|don'?t|instead|rename|change|remove)\b)\s*(?:[-*]\s*)?(?:lgtm|looks good(?: to me)?|looks great|ship it|approved?|thanks?(?: you)?|thank you|nice(?: work| one)?|great(?: work)?|perfect|good job|\+1|:?\+1:?|👍|✅|sgtm|nit:?\s*(?:none|nothing))(?![A-Za-z0-9])[\s\S]{0,40}$/i;
var REQUESTS = [
  /\b(?:please|pls)\s+(?:use|change|remove|rename|add|move|avoid|replace|drop|keep|stop|don'?t|do not)\b/i,
  /\b(?:should|needs? to|must|have to|ought to)\s+(?:be|use|not|never|always|go|live|have|call|return|throw|handle)\b/i,
  /\buse\s+\S+(?:\s+\S+){0,4}\s+(?:instead|here|there)\b/i,
  /\b(?:don'?t|do not|never|avoid|stop)\s+\w+/i,
  /\b(?:instead of|rather than)\b/i,
  /\bwhy not\s+\w+/i,
  /\bthis (?:is|was) (?:wrong|incorrect|broken|not (?:right|what))\b/i,
  /\b(?:not|isn'?t|aren'?t) (?:what|how) (?:we|i|it)\b/i
];
var REVIEW_THRESHOLD = 0.25;
var MACHINE_START = /^\s*<(?:task-notification|system-reminder|system_reminder|local-command-[a-z]+|command-(?:name|message)|attached_files|open_and_recently_viewed_files)\b/i;
var MACHINE_LINE = /^\s*(?:at\s+\S+\s*\(|\d{4}-\d\d-\d\d[T ]\d\d:\d\d|\[\d\d:\d\d|\[(?:info|warn|error|debug)\]|(?:error|warning|fatal)[:\s]|npm (?:err|warn)|[$>]\s|\w+Error:|Traceback|>>>|={3,}|-{3,}\s*$|\s*\^+\s*$)/i;
var STATUS_TEXT = /\b(?:completed|exited|finished) \(exit code \d+\)|\bBackground command\b|\bBash command\b.*\b(?:completed|failed)\b/i;
function noInstructionReason(text) {
  const t = text.trim();
  if (t === "") return "empty";
  if (MACHINE_START.test(t)) return "a notification, not an instruction";
  const lines = t.split(/\r?\n/).filter((l) => l.trim() !== "");
  if (lines.length >= 2 && lines.every((l) => /^\s*>/.test(l))) return "a quoted comment, not an instruction";
  if (lines.length >= 3) {
    const machine = lines.filter((l) => MACHINE_LINE.test(l)).length;
    if (machine / lines.length >= 0.6) return "a pasted log, not an instruction";
  }
  if (STATUS_TEXT.test(t) && !/\b(?:please|should|must|don'?t|do not|never|always|instead|stop|use|change|fix)\b/i.test(t)) {
    return "a status message, not an instruction";
  }
  return null;
}
function isApprovalOnly(text) {
  const t = text.trim();
  if (t === "") return true;
  return t.split(/\s+/).length <= 8 && APPROVAL.test(t);
}
function classifyCorrection(text, kind) {
  if (kind === "human_push") {
    return { correction: true, confidence: 1, why: "a person changed the branch the agent wrote" };
  }
  if (isApprovalOnly(text)) return { correction: false, confidence: 0, why: "an approval or an acknowledgement" };
  if (kind !== "change_request") {
    const none = noInstructionReason(text);
    if (none !== null) return { correction: false, confidence: 0, why: none };
  }
  if (kind === "change_request") {
    return { correction: true, confidence: 0.9, why: "a change request" };
  }
  const scored = scoreCorrection(text);
  const asks = REQUESTS.find((re) => re.test(text));
  if (kind === "local_session") {
    return scored.confidence >= 0.4 ? { correction: true, confidence: scored.confidence, why: scored.signals.join(", ") } : { correction: false, confidence: scored.confidence, why: "thinking aloud, not correcting" };
  }
  if (scored.confidence >= REVIEW_THRESHOLD || asks !== void 0) {
    return {
      correction: true,
      confidence: Math.max(scored.confidence, asks === void 0 ? 0 : 0.5),
      why: scored.signals.length > 0 ? scored.signals.join(", ") : "asks for a change"
    };
  }
  return { correction: false, confidence: scored.confidence, why: "a question or a remark, not a request to change" };
}
var TEXT_CAP = 600;
function recordOf(input) {
  const text = redact(input.text.trim()).slice(0, TEXT_CAP);
  return {
    at: input.at,
    by: input.by,
    kind: input.kind,
    text,
    ...input.url === void 0 ? {} : { url: input.url }
  };
}

// src/commands/local-hook.ts
function captureLocal(input, who, now) {
  if (input === null || typeof input.prompt !== "string" || input.prompt.trim() === "") {
    return { send: false, why: "no message" };
  }
  if (input.prompt.trimStart().startsWith("/")) return { send: false, why: "a command" };
  const verdict = classifyCorrection(input.prompt, "local_session");
  if (!verdict.correction) return { send: false, why: verdict.why };
  const record = recordOf({ at: now, by: who, kind: "local_session", text: input.prompt });
  return {
    send: true,
    why: verdict.why,
    record,
    key: createHash("sha256").update(record.text).digest("hex").slice(0, 16)
  };
}
var SAID_CAP_BYTES = 20 * 1024 * 1024;
var saidPath = (repo, home = homedir4()) => join21(home, ".cache", "bsf", "said", `${repo.replace(/[^A-Za-z0-9._-]+/g, "_")}.jsonl`);
function forgetSaid(path2) {
  if (!existsSync14(path2)) return false;
  rmSync10(path2, { force: true });
  return true;
}
var SEEN_CAP = 500;
var seenPath = (home = homedir4()) => join21(home, ".cache", "bsf", "sent-corrections.json");
function readSent(path2 = seenPath()) {
  let doc;
  try {
    doc = JSON.parse(readFileSync14(path2, "utf8"));
  } catch {
    return [];
  }
  if (Array.isArray(doc)) {
    return doc.filter((k) => typeof k === "string").map((key) => ({ key, at: "", title: "", repo: "" }));
  }
  const sent = doc?.sent;
  if (!Array.isArray(sent)) return [];
  return sent.filter(
    (r) => typeof r === "object" && r !== null && typeof r.key === "string"
  );
}
function alreadySent(key, path2 = seenPath()) {
  return readSent(path2).some((r) => r.key === key);
}
function markSent(key, path2 = seenPath(), about) {
  const sent = [
    ...readSent(path2),
    { key, at: about?.at ?? "", title: about?.title ?? "", repo: about?.repo ?? "" }
  ].slice(-SEEN_CAP);
  mkdirSync10(dirname3(path2), { recursive: true });
  writeFileSync13(path2, JSON.stringify({ sent }, null, 2));
}
function renderSent(sent) {
  if (sent.length === 0) {
    return "Nothing has been recorded from this machine yet.\n\nThe hook watches what you type at an agent and records a correction for the next scheduled hardening review. Turn it off with: bsf local-hook --uninstall";
  }
  const lines = [`${sent.length} correction(s) recorded from this machine, oldest first:`, ""];
  for (const r of sent) {
    const when = r.at === "" ? "(before this was recorded)" : r.at;
    const what = r.title === "" ? "(not recorded)" : r.title;
    lines.push(`${when}  ${r.repo === "" ? "" : `${r.repo}  `}${what}`);
  }
  lines.push(
    "",
    "Each one waits for the next scheduled hardening review, which reads everything captured since the last one in batch. Turn the hook off with: bsf local-hook --uninstall"
  );
  return lines.join("\n");
}

// src/local/memex-bin.ts
import { createHash as createHash2 } from "node:crypto";
import { spawn as spawn5 } from "node:child_process";
import { chmodSync as chmodSync2, existsSync as existsSync15, mkdirSync as mkdirSync11, readdirSync as readdirSync5, renameSync, writeFileSync as writeFileSync14 } from "node:fs";
import { homedir as homedir5, tmpdir as tmpdir9 } from "node:os";
import { join as join22 } from "node:path";
var MEMEX_VERSION = "0.36.0";
var MEMEX_ASSETS = [
  { platform: "win32", arch: "x64", file: "memex-0.36.0-windows-x86_64.zip", sha256: "f834c651c27f5b4d0a17ba36d791841c262986c4f04cd7b3cf89bf83b74d5afe" },
  { platform: "linux", arch: "x64", file: "memex-0.36.0-linux-x86_64.tar.gz", sha256: "eafa2d1f215ba3a1c1dafd9bf16eb10f46a4fd7c66c2f9f4b34c20f756a70876" },
  { platform: "linux", arch: "arm64", file: "memex-0.36.0-linux-arm64.tar.gz", sha256: "43a99dd163cbf1fcabd0060c183d13f2915bc00aa0d9deeae0488f2cf84eb78a" },
  { platform: "darwin", arch: "arm64", file: "memex-0.36.0-macos-arm64.tar.gz", sha256: "ee917b059e7a6779ad92026126defb0c6bfccbf2e41f3cddd6325b8438bc82b7" }
];
function memexAsset(platform, arch) {
  return MEMEX_ASSETS.find((a) => a.platform === platform && a.arch === arch) ?? null;
}
function runCmd(bin, args) {
  return new Promise((resolve4) => {
    const child = spawn5(bin, [...args], { stdio: ["ignore", "pipe", "ignore"] });
    let stdout2 = "";
    child.stdout.on("data", (d) => {
      stdout2 += d.toString("utf8");
    });
    child.on("close", (code) => resolve4({ code: code ?? 1, stdout: stdout2 }));
    child.on("error", () => resolve4({ code: 1, stdout: stdout2 }));
  });
}
async function memexVersionOk(binary) {
  if (!existsSync15(binary)) return false;
  const r = await runCmd(binary, ["--version"]);
  return r.code === 0 && r.stdout.includes(MEMEX_VERSION);
}
function findBinary(dir) {
  const target = process.platform === "win32" ? "memex.exe" : "memex";
  for (const e of readdirSync5(dir, { withFileTypes: true })) {
    const full = join22(dir, e.name);
    if (e.isDirectory()) {
      const nested = findBinary(full);
      if (nested) return nested;
    } else if (e.name.toLowerCase() === target) return full;
  }
  return null;
}
async function ensureMemex(home = homedir5()) {
  const dir = join22(home, ".config", "bsf", "memex", MEMEX_VERSION);
  const binary = join22(dir, process.platform === "win32" ? "memex.exe" : "memex");
  if (await memexVersionOk(binary)) return binary;
  const asset = memexAsset(process.platform, process.arch);
  if (!asset) throw new Error(`memex ${MEMEX_VERSION} has no prebuilt binary for ${process.platform}/${process.arch}`);
  mkdirSync11(dir, { recursive: true });
  const archive = join22(tmpdir9(), asset.file);
  const response = await fetch(`https://github.com/nicosuave/memex/releases/download/v${MEMEX_VERSION}/${asset.file}`);
  if (!response.ok) throw new Error(`memex download failed: HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const digest = createHash2("sha256").update(bytes).digest("hex");
  if (digest !== asset.sha256) throw new Error(`memex sha256 mismatch: got ${digest}, expected ${asset.sha256}`);
  writeFileSync14(archive, bytes);
  await runCmd("tar", ["-xf", archive, "-C", dir]);
  const found = findBinary(dir);
  if (!found) throw new Error(`memex archive unpacked but no binary found in ${dir}`);
  if (found !== binary) renameSync(found, binary);
  if (process.platform !== "win32") chmodSync2(binary, 493);
  if (!await memexVersionOk(binary)) throw new Error(`memex binary at ${binary} failed --version`);
  return binary;
}

// src/local/memex-sync.ts
var HOOK_START = "# software factory: local-hook start";
var HOOK_END = "# software factory: local-hook end";
var THROTTLE_MS = 5 * 6e4;
var consentFilePath = (home = homedir6()) => join23(home, ".config", "bsf", "local-hook.json");
function readLocalConsents(home = homedir6()) {
  const file = consentFilePath(home);
  if (!existsSync16(file)) return [];
  try {
    const parsed = JSON.parse(readFileSync15(file, "utf8"));
    return Array.isArray(parsed.consents) ? parsed.consents : [];
  } catch {
    return [];
  }
}
function writeLocalConsents(consents, home = homedir6()) {
  const file = consentFilePath(home);
  mkdirSync12(dirname4(file), { recursive: true });
  writeFileSync15(file, `${JSON.stringify({ consents }, null, 2)}
`, "utf8");
}
function resolveGitHooksDir(repoPath) {
  try {
    const custom = execFileSync7("git", ["config", "--get", "core.hooksPath"], { cwd: repoPath, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (custom) return resolve3(repoPath, custom);
  } catch {
  }
  return join23(repoPath, ".git", "hooks");
}
function removeGitHookBlock(content) {
  return content.replace(new RegExp(`\\r?\\n?${HOOK_START}[\\s\\S]*?${HOOK_END}\\r?\\n?`, "g"), "\n");
}
function injectGitHook(hookFile, snippet) {
  mkdirSync12(dirname4(hookFile), { recursive: true });
  const existing = existsSync16(hookFile) ? readFileSync15(hookFile, "utf8") : "#!/bin/sh\n";
  const next = `${removeGitHookBlock(existing).trimEnd()}

${HOOK_START}
${snippet}
${HOOK_END}
`;
  writeFileSync15(hookFile, next, "utf8");
  if (process.platform !== "win32") chmodSync3(hookFile, 493);
}
function installLocalHook(opts) {
  if (opts.isPublic && !opts.allowPublic) {
    throw new Error(`Refusing to install local-hook on public repository ${opts.repo} without --allow-public.`);
  }
  const absRepo = resolve3(opts.repoPath);
  const consents = readLocalConsents(opts.home).filter((c) => resolve3(c.repoPath) !== absRepo);
  consents.push({ repo: opts.repo, repoPath: absRepo, allowPublic: Boolean(opts.allowPublic), withChecks: Boolean(opts.withChecks), installedAt: (/* @__PURE__ */ new Date()).toISOString() });
  writeLocalConsents(consents, opts.home);
  const hooksDir = resolveGitHooksDir(absRepo);
  const launcher = "./.factory/bin/bsf";
  const posixRepo = absRepo.replace(/\\/g, "/");
  injectGitHook(join23(hooksDir, "post-commit"), `if [ -x "${launcher}" ]; then ("${launcher}" local-hook --sync --repo "${opts.repo}" --repo-path "${posixRepo}" >/dev/null 2>&1 &); fi`);
  if (opts.withChecks) {
    injectGitHook(join23(hooksDir, "pre-push"), `if [ -x "${launcher}" ]; then "${launcher}" check-local || exit 1; fi`);
  }
  return `Installed universal memex local-hook for ${opts.repo} (covers all 21+ harnesses via background git hook).`;
}
function uninstallLocalHook(repoPath, home = homedir6()) {
  const absRepo = resolve3(repoPath);
  writeLocalConsents(readLocalConsents(home).filter((c) => resolve3(c.repoPath) !== absRepo), home);
  const hooksDir = resolveGitHooksDir(absRepo);
  for (const name of ["post-commit", "pre-push"]) {
    const file = join23(hooksDir, name);
    if (!existsSync16(file)) continue;
    writeFileSync15(file, removeGitHookBlock(readFileSync15(file, "utf8")), "utf8");
  }
  return `Removed local-hook for ${absRepo}.`;
}
async function uploadCorrection(store, rec) {
  await store.data.updateJson(
    "hooks/said.json",
    (cur) => ({
      next: {
        ...cur?.last_hardened_at ? { last_hardened_at: cur.last_hardened_at } : {},
        records: [
          ...cur?.records ?? [],
          { key: rec.key, at: rec.at, by: rec.by, kind: "local_hook", title: rec.title, text: rec.text.slice(0, 2e3) }
        ].slice(-200)
      },
      result: void 0
    }),
    `hooks: sync local correction (${rec.key.slice(0, 8)})`
  );
}
async function syncMemexCorrections(opts) {
  const absRepo = resolve3(opts.repoPath);
  const consents = readLocalConsents(opts.home);
  const consent = consents.find((c) => resolve3(c.repoPath) === absRepo);
  if (!consent) return { scannedSessions: 0, captured: 0, skippedReason: "not consented" };
  if (!opts.force && consent.lastSyncAt && Date.now() - Date.parse(consent.lastSyncAt) < THROTTLE_MS) {
    return { scannedSessions: 0, captured: 0, skippedReason: "throttled" };
  }
  let memexBin = null;
  try {
    memexBin = await ensureMemex();
  } catch {
    memexBin = null;
  }
  if (!memexBin) return { scannedSessions: 0, captured: 0, skippedReason: "memex binary unavailable" };
  try {
    execFileSync7(memexBin, ["--non-interactive", "--no-update-check", "index"], { stdio: "ignore", timeout: 6e4 });
  } catch {
  }
  let sessionsRaw = "[]";
  try {
    sessionsRaw = execFileSync7(memexBin, ["--non-interactive", "--no-update-check", "sessions", "--cwd", absRepo, "--origin", "regular", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3e4 });
  } catch {
    return { scannedSessions: 0, captured: 0, skippedReason: "no memex sessions" };
  }
  let sessions = [];
  try {
    const parsed = JSON.parse(sessionsRaw);
    sessions = Array.isArray(parsed) ? parsed : [];
  } catch {
    return { scannedSessions: 0, captured: 0, skippedReason: "invalid memex json" };
  }
  const watermarkMs = consent.lastSyncAt ? Date.parse(consent.lastSyncAt) : 0;
  let captured = 0;
  for (const s of sessions.slice(0, 25)) {
    if (!s.id || watermarkMs > 0 && s.updated_at && Date.parse(s.updated_at) < watermarkMs) continue;
    let detailRaw = "";
    try {
      detailRaw = execFileSync7(memexBin, ["--non-interactive", "--no-update-check", "session", s.id, "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 2e4 });
    } catch {
      continue;
    }
    let detail;
    try {
      detail = JSON.parse(detailRaw);
    } catch {
      continue;
    }
    for (const msg of detail.messages ?? []) {
      if (msg.role !== "user" || typeof msg.content !== "string") continue;
      const nowIso = msg.timestamp ?? (/* @__PURE__ */ new Date()).toISOString();
      const res = captureLocal({ prompt: msg.content }, "local-user", nowIso);
      if (!res.send || !res.key || !res.record || alreadySent(res.key)) continue;
      const firstLine = res.record.text.split(/\r?\n/)[0]?.slice(0, 120) ?? "Local correction";
      if (opts.onCapture) {
        try {
          await opts.onCapture({ key: res.key, title: firstLine, text: res.record.text, at: nowIso, by: res.record.by });
        } catch {
          continue;
        }
      }
      markSent(res.key, void 0, { at: nowIso, title: firstLine, repo: opts.repo });
      captured++;
    }
  }
  writeLocalConsents(consents.map((c) => resolve3(c.repoPath) === absRepo ? { ...c, lastSyncAt: (/* @__PURE__ */ new Date()).toISOString() } : c), opts.home);
  return { scannedSessions: sessions.length, captured };
}

// src/cli.ts
var VERSION = "1.0.0";
function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const cur = argv[i];
    if (cur.startsWith("--")) {
      const eq = cur.indexOf("=");
      if (eq > 0) {
        flags[cur.slice(2, eq)] = cur.slice(eq + 1);
      } else {
        const key = cur.slice(2);
        const next = argv[i + 1];
        if (next !== void 0 && !next.startsWith("--")) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(cur);
    }
  }
  return { positionals, flags };
}
function strFlag(flags, key) {
  const v = flags[key];
  return typeof v === "string" && v !== "" ? v : void 0;
}
function detectRepoSlug(cwd) {
  if (process.env["GITHUB_REPOSITORY"]) return process.env["GITHUB_REPOSITORY"];
  try {
    const url = execFileSync8("git", ["remote", "get-url", "origin"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const m = /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?$/i.exec(url);
    if (m?.[1]) return m[1];
  } catch {
  }
  throw new Error("Could not determine repository slug (pass --repo OWNER/NAME or set GITHUB_REPOSITORY).");
}
async function makeGitHubClient(repo) {
  const appId = process.env["FACTORY_APP_ID"];
  const appKey = process.env["FACTORY_APP_PRIVATE_KEY"];
  if (appId && appKey) {
    const getToken = tokenSource(
      () => mintInstallationToken(appId, appKey, repo, {
        contents: "write",
        issues: "write",
        pull_requests: "write",
        checks: "write",
        actions: "write"
      })
    );
    return new GitHub({ repo, tokenFrom: getToken });
  }
  const token = process.env["GH_TOKEN"] ?? process.env["GITHUB_TOKEN"];
  return new GitHub({ repo, ...token ? { token } : {} });
}
function printHelp() {
  process.stdout.write(
    [
      `bsf ${VERSION} \u2014 Universal Software Factory Runner`,
      "",
      "Commands:",
      "  bsf connect [--detect] [--refresh] [--driver ID] [--provider ID] [--auth MODE] [--base-url URL]",
      "  bsf harness ensure|test",
      "  bsf chat --mode warm|turn|approve|apply-edit [--chat-id ID] [--inbox-id ID] [--issue N] [--actor USER]",
      "  bsf work --work-item ID [--mode standard|tournament|pr-revision|setup-trial]",
      "  bsf check-pr policy|clear|review|ci-failure [options]",
      "  bsf check-local [--prose]",
      "  bsf schedule --job garden|harden|upgrade|all [--default-branch NAME]",
      "  bsf sandbox checks|setup|prove [--repo-path DIR]",
      "  bsf guardrails sync|run-static|run-formal|run-prose [--repo-path DIR]",
      "  bsf local-hook --install|--uninstall|--sync|--sent|--forget [--repo OWNER/NAME] [--allow-public] [--with-checks]",
      "  bsf schema-surface [--check|--freeze]",
      "  bsf doctor",
      ""
    ].join("\n")
  );
}
async function main() {
  const { positionals, flags } = parseArgs(process.argv.slice(2));
  if (flags["version"] === true || positionals[0] === "--version") {
    const versionFile = join24(dirname5(fileURLToPath2(import.meta.url)), "VERSION");
    const out = existsSync17(versionFile) ? readFileSync16(versionFile, "utf8").trim() : VERSION;
    process.stdout.write(`${out}
`);
    return 0;
  }
  if (positionals.length === 0 || flags["help"] === true || positionals[0] === "help") {
    printHelp();
    return 0;
  }
  const cmd = positionals[0];
  const repoDir = strFlag(flags, "repo-path") ?? process.cwd();
  switch (cmd) {
    case "schema-surface": {
      const frozenPath = join24(SCHEMA_DIR, SURFACE_FILE);
      const live = surfaceForDirectory(SCHEMA_DIR);
      if (flags["freeze"] === true) {
        const at = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
        writeFrozen(frozenPath, live, at, 2);
        process.stdout.write(`froze ${Object.keys(live).length} schema files at ${at}
`);
        return 0;
      }
      if (!existsSync17(frozenPath)) {
        process.stderr.write(`${frozenPath} does not exist; run bsf schema-surface --freeze
`);
        return 1;
      }
      const frozen = readFrozen(frozenPath).surface;
      const drift = compareSurface(frozen, live);
      const breaking = uncoveredBreaking(frozen, live, drift);
      for (const d of breaking) process.stderr.write(`BREAKING  ${d.file}${d.pointer} ${d.what}
`);
      if (breaking.length > 0) return 1;
      process.stdout.write("the schemas match the frozen shape\n");
      return 0;
    }
    case "check-local": {
      const res = await runCheckLocal({
        repoDir,
        includeProse: flags["prose"] === true
      });
      process.stdout.write(`${res.summary}
`);
      return res.ok ? 0 : 1;
    }
    case "guardrails": {
      const sub = positionals[1] ?? "sync";
      const list = loadGuardrails(repoDir);
      if (sub === "sync") {
        writeGuardrailsWithCopy(repoDir, list);
        process.stdout.write(`Synced ${list.guardrails.filter((g) => g.status === "active").length} active guardrails to .factory/guardrails/GUARDRAILS.md
`);
        return 0;
      }
      const changed = (strFlag(flags, "files") ?? "").split(",").filter(Boolean);
      if (sub === "run-static") {
        const r = await runStaticGuardrails(repoDir, changed, list);
        for (const f of r.failures) process.stderr.write(`FAIL ${f.id}: ${f.detail}
`);
        return r.ok ? 0 : 1;
      }
      if (sub === "run-formal") {
        const r = await runFormalGuardrails(repoDir, changed, list);
        for (const f of r.failures) process.stderr.write(`FAIL ${f.id}: ${f.detail}
`);
        return r.ok ? 0 : 1;
      }
      if (sub === "run-prose") {
        const cfg = loadFactoryConfig(repoDir);
        const harness = resolveHarness(cfg);
        if (!hasHarnessAuth(harness)) {
          throw new Error(`Missing auth for configured harness (${harness.label}). Set FACTORY_HARNESS_AUTH or run \`./.factory/bin/bsf connect\`.`);
        }
        const r = await runProseGuardrails({ repoDir, changedFiles: changed, list, harness, model: cfg.models.prose });
        for (const f of r.failures) process.stderr.write(`FAIL ${f.id}: ${f.detail}
`);
        return r.ok ? 0 : 1;
      }
      throw new Error(`Unknown guardrails subcommand: ${sub}`);
    }
    case "sandbox": {
      const sub = positionals[1] ?? "checks";
      const recipe = loadSandboxRecipe(repoDir);
      const secrets = parseSandboxSecretsEnv(process.env["FACTORY_SANDBOX_ENV"]);
      const sup = new SandboxSupervisor(repoDir, recipe, secrets);
      if (sub === "setup") {
        await sup.runSetup();
        return 0;
      }
      if (sub === "checks") {
        const res = await sup.runChecks(repoDir);
        for (const r of res.results) {
          process.stdout.write(`${r.result.code === 0 ? "PASS" : "FAIL"} ${r.check.name}
`);
        }
        return res.ok ? 0 : 1;
      }
      if (sub === "prove") {
        try {
          await sup.runSetup();
          await sup.startServices();
          const res = await sup.runChecks(repoDir);
          for (const r of res.results) {
            process.stdout.write(`${r.result.code === 0 ? "PASS" : "FAIL"} ${r.check.name}
`);
          }
          if (!res.ok) return 1;
          await sup.startDaemons(repoDir);
          process.stdout.write(
            `Sandbox proof passed (${recipe.services.length} service(s), ${recipe.checks.length} check(s), ${recipe.daemons.length} daemon(s)).
`
          );
          return 0;
        } finally {
          await sup.stopAll();
        }
      }
      throw new Error(`Unknown sandbox subcommand: ${sub}`);
    }
    case "local-hook": {
      if (flags["sent"] === true) {
        process.stdout.write(`${renderSent(readSent())}
`);
        return 0;
      }
      if (flags["forget"] === true) {
        const repo = strFlag(flags, "repo") ?? detectRepoSlug(repoDir);
        const removed = forgetSaid(saidPath(repo));
        process.stdout.write(removed ? `Deleted local cache for ${repo}.
` : `No local cache found for ${repo}.
`);
        return 0;
      }
      if (flags["uninstall"] === true) {
        process.stdout.write(`${uninstallLocalHook(repoDir)}
`);
        return 0;
      }
      if (flags["install"] === true) {
        const repo = strFlag(flags, "repo") ?? detectRepoSlug(repoDir);
        let isPublic = false;
        try {
          const isPrivate = execFileSync8("gh", ["repo", "view", repo, "--json", "isPrivate", "-q", ".isPrivate"], {
            cwd: repoDir,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
            timeout: 1e4
          }).trim();
          if (isPrivate === "false") isPublic = true;
        } catch {
        }
        const msg = installLocalHook({
          repo,
          repoPath: repoDir,
          isPublic,
          allowPublic: flags["allow-public"] === true,
          withChecks: flags["with-checks"] === true
        });
        process.stdout.write(`${msg}
`);
        return 0;
      }
      if (flags["sync"] === true) {
        const repo = strFlag(flags, "repo") ?? detectRepoSlug(repoDir);
        const targetPath = strFlag(flags, "repo-path") ?? repoDir;
        let store = null;
        try {
          const gh = await makeGitHubClient(repo);
          store = new FactoryStore(gh);
        } catch {
        }
        const res = await syncMemexCorrections({
          repo,
          repoPath: targetPath,
          force: flags["force"] === true,
          onCapture: async (rec) => {
            if (!store) throw new Error("GitHub authentication unavailable for local-hook upload.");
            await uploadCorrection(store, rec);
          }
        });
        process.stdout.write(`memex-sync: scanned ${res.scannedSessions} session(s), captured ${res.captured}${res.skippedReason ? ` (${res.skippedReason})` : ""}
`);
        return 0;
      }
      throw new Error("Pass one of --install, --uninstall, --sync, --sent, or --forget.");
    }
    case "chat": {
      const repo = strFlag(flags, "repo") ?? detectRepoSlug(repoDir);
      const gh = await makeGitHubClient(repo);
      const mode = strFlag(flags, "mode") ?? "warm";
      const issueStr = strFlag(flags, "issue");
      const chatId = strFlag(flags, "chat-id");
      const inboxId = strFlag(flags, "inbox-id");
      const issueEvent = strFlag(flags, "message") ? null : readIssueEvent(process.env, loadPolicyConfig(repoDir));
      if (issueEvent && "skip" in issueEvent) {
        process.stdout.write(`${issueEvent.skip}
`);
        return 0;
      }
      const messageText = strFlag(flags, "message") ?? issueEvent?.message;
      await runChiefOfStaff({
        gh,
        repoDir,
        mode,
        ...chatId ? { chatId } : {},
        ...inboxId ? { inboxId } : {},
        ...issueStr ? { issueNumber: Number(issueStr) } : {},
        actor: strFlag(flags, "actor") ?? process.env["GITHUB_ACTOR"] ?? "owner",
        ...messageText ? { messageText } : {},
        ...process.env["ANTHROPIC_API_KEY"] ? { anthropicApiKey: process.env["ANTHROPIC_API_KEY"] } : {},
        actionsRunId: process.env["GITHUB_RUN_ID"] ? Number(process.env["GITHUB_RUN_ID"]) : null
      });
      return 0;
    }
    case "work": {
      const repo = strFlag(flags, "repo") ?? detectRepoSlug(repoDir);
      const workItemId = strFlag(flags, "work-item");
      if (!workItemId) throw new Error("--work-item is required.");
      const gh = await makeGitHubClient(repo);
      if (flags["mark-aborted"] === true) {
        const reason = strFlag(flags, "reason") ?? "The workflow job stopped or timed out before finishing.";
        const updated = await markWorkItemAborted({ gh, workItemId, reason });
        process.stdout.write(updated ? `Marked ${workItemId} as aborted.
` : `${workItemId} already finished.
`);
        return 0;
      }
      const cfg = loadFactoryConfig(repoDir);
      const harness = resolveHarness(cfg);
      const appPrivateKey = process.env["FACTORY_APP_PRIVATE_KEY"];
      const githubToken = process.env["GITHUB_TOKEN"];
      const run2 = await runWorkSupervisor({
        gh,
        repoDir,
        workItemId,
        mode: strFlag(flags, "mode") ?? "standard",
        ...harness.authSecret ? { anthropicApiKey: harness.authSecret } : {},
        ...appPrivateKey ? { appPrivateKey } : {},
        ...githubToken ? { githubToken } : {},
        actionsRunId: process.env["GITHUB_RUN_ID"] ? Number(process.env["GITHUB_RUN_ID"]) : null
      });
      const costText = run2.billing_mode === "subscription" ? `Included (~$${run2.cost_usd.toFixed(2)} est.)` : run2.billing_mode === "credits" ? "credits" : `$${run2.cost_usd.toFixed(2)}`;
      process.stdout.write(`Run ${run2.id}: ${run2.outcome} (${costText}, ${run2.duration_sec}s)
`);
      return run2.outcome === "passed" ? 0 : 1;
    }
    case "connect": {
      const repo = strFlag(flags, "repo");
      const driver = strFlag(flags, "driver");
      const auth = strFlag(flags, "auth");
      const provider = strFlag(flags, "provider");
      const baseUrl = strFlag(flags, "base-url");
      const apiKey = strFlag(flags, "api-key");
      await runConnectCommand({
        repoDir,
        ...repo ? { repo } : {},
        detectOnly: Boolean(flags["detect"]),
        refresh: Boolean(flags["refresh"]),
        ...driver ? { driver } : {},
        ...auth ? { auth } : {},
        ...provider ? { provider } : {},
        ...baseUrl ? { baseUrl } : {},
        ...apiKey ? { apiKey } : {},
        skipSecretUpload: Boolean(flags["skip-secret-upload"]),
        skipSmokeTest: Boolean(flags["skip-smoke-test"]),
        allowPublicSubscription: Boolean(flags["allow-public-subscription"])
      });
      return 0;
    }
    case "harness": {
      const sub = positionals[1];
      if (sub === "ensure") {
        let cfg;
        try {
          cfg = loadFactoryConfig(repoDir);
        } catch {
          cfg = null;
        }
        const res = ensureHarnessCli(cfg);
        process.stdout.write(`${res.message}
`);
        return 0;
      }
      if (sub === "test") {
        const res = await runHarnessSmokeTest(repoDir);
        process.stdout.write(`${res.message}
`);
        return res.ok ? 0 : 1;
      }
      throw new Error(`Unknown harness subcommand: ${sub}`);
    }
    case "check-pr": {
      const sub = positionals[1];
      const repo = strFlag(flags, "repo") ?? detectRepoSlug(repoDir);
      const gh = await makeGitHubClient(repo);
      if (sub === "policy") {
        const pr = Number(strFlag(flags, "pr"));
        const pipeline = strFlag(flags, "pipeline");
        const r = await runCheckPrPolicy({ gh, repoDir, prNumber: pr, ...pipeline ? { pipeline } : {} });
        for (const v of r.violations) process.stderr.write(`POLICY VIOLATION: ${v}
`);
        return r.ok ? 0 : 1;
      }
      if (sub === "clear") {
        const pr = Number(strFlag(flags, "pr"));
        const sha = strFlag(flags, "sha") ?? "";
        const apiKey = process.env["ANTHROPIC_API_KEY"];
        const r = await runCheckPrClear({ gh, repoDir, prNumber: pr, headSha: sha, ...apiKey ? { anthropicApiKey: apiKey } : {} });
        process.stdout.write(`${r.summary}
`);
        return r.ok ? 0 : 1;
      }
      if (sub === "review") {
        const pr = Number(strFlag(flags, "pr"));
        const r = await handlePrReviewRevision({
          gh,
          prNumber: pr,
          reviewer: strFlag(flags, "reviewer") ?? "owner",
          reviewBody: process.env["REVIEW_BODY"] ?? "",
          defaultBranch: strFlag(flags, "default-branch") ?? "main"
        });
        process.stdout.write(`${r.reason}
`);
        return 0;
      }
      if (sub === "ci-failure") {
        const r = await handleMainlineCiFailure({
          gh,
          suiteName: strFlag(flags, "suite") ?? "CI",
          headSha: strFlag(flags, "sha") ?? "",
          defaultBranch: strFlag(flags, "default-branch") ?? "main"
        });
        process.stdout.write(r.created ? `Created repair item ${r.workItemId}
` : "Skipped.\n");
        return 0;
      }
      if (sub === "on-push") {
        const r = await handleMainlinePush({
          gh,
          defaultBranch: strFlag(flags, "default-branch") ?? "main"
        });
        process.stdout.write(`on-push: synced ${r.syncedMerged.length} merged PR(s), dispatched ${r.conflictDispatched.length} conflict fix(es).
`);
        return 0;
      }
      throw new Error(`Unknown check-pr subcommand: ${sub}`);
    }
    case "schedule": {
      const repo = strFlag(flags, "repo") ?? detectRepoSlug(repoDir);
      const gh = await makeGitHubClient(repo);
      const job = strFlag(flags, "job") ?? "all";
      const defaultBranch = strFlag(flags, "default-branch") ?? "main";
      const jobs = job === "all" ? ["garden", "harden", "upgrade"] : [job];
      for (const j of jobs) {
        const r = await runScheduleJob({ gh, repoDir, job: j, defaultBranch });
        process.stdout.write(`${j}: ${r.status}
`);
      }
      return 0;
    }
    case "preview-pr": {
      const base = strFlag(flags, "base") ?? "main";
      const title = strFlag(flags, "title") ?? "Preview PR";
      const pipeline = strFlag(flags, "pipeline") ?? "product_work";
      const specPath = strFlag(flags, "spec");
      const noLlm = Boolean(flags["no-llm"]);
      const specMarkdown = specPath && existsSync17(specPath) ? readFileSync16(specPath, "utf8") : title;
      const diffShort = execFileSync8("git", ["diff", "--shortstat", `${base}..HEAD`], { cwd: repoDir, encoding: "utf8" }).trim();
      const diffStatText = execFileSync8("git", ["diff", "--stat", `${base}..HEAD`], { cwd: repoDir, encoding: "utf8" }).trim();
      const diffExcerpt = execFileSync8("git", ["diff", `${base}..HEAD`], { cwd: repoDir, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }).trim();
      const filesMatch = /(\d+)\s+files?\s+changed/.exec(diffShort);
      const insMatch = /(\d+)\s+insertions?\(\+\)/.exec(diffShort);
      const delMatch = /(\d+)\s+deletions?\(-\)/.exec(diffShort);
      const diffStat = filesMatch ? { filesChanged: Number(filesMatch[1] ?? 0), insertions: Number(insMatch?.[1] ?? 0), deletions: Number(delMatch?.[1] ?? 0), summaryLine: diffShort } : null;
      const gates = { static: "pass", formal: "skip", prose: "skip", verifier: "pass" };
      const attempts = [{
        attempt: 1,
        builder_report: diffStatText || "Local diff preview.",
        builder_complete: true,
        gates,
        verifier_verdict: "pass",
        verifier_breakdown: "Local preview run.",
        media: [],
        trajectories: {},
        cost_usd: 0,
        duration_sec: 1
      }];
      let repo = "owner/repo";
      try {
        repo = detectRepoSlug(repoDir);
      } catch {
      }
      let model = "sonnet";
      let harness = resolveHarness(null);
      try {
        const cfg = loadFactoryConfig(repoDir);
        model = cfg.models.chief_of_staff;
        harness = resolveHarness(cfg);
      } catch {
      }
      const presenter = !noLlm && hasHarnessAuth(harness) ? await runPrPresenter({
        repoDir,
        repo,
        runId: "run_preview",
        title,
        pipeline,
        mode: "standard",
        outcome: "passed",
        updatingExistingPr: false,
        specMarkdown,
        diffStatText,
        diffStat,
        diffExcerpt,
        gates,
        attempts,
        artifacts: [],
        harness,
        model
      }) : null;
      const rendered = renderPrBody({
        repo,
        runId: "run_preview",
        pipeline,
        outcome: "passed",
        gates,
        attempts,
        durationSec: 60,
        costUsd: 0,
        diffStat,
        presenterMarkdown: presenter?.markdown ?? null
      });
      process.stdout.write(`${rendered}
`);
      return 0;
    }
    case "doctor": {
      const cfg = loadFactoryConfig(repoDir);
      loadSandboxRecipe(repoDir);
      loadGuardrails(repoDir);
      const harness = resolveHarness(cfg);
      const staleModels = Object.entries(cfg.models).filter(([, m]) => /claude-(opus|sonnet|haiku)-5-5/i.test(m));
      if (staleModels.length > 0) {
        process.stderr.write(`Warning: placeholder model slug(s) in factory.yaml (${staleModels.map(([k, v]) => `${k}=${v}`).join(", ")}). Update to valid model IDs (e.g. opus / sonnet) or run \`./.factory/bin/bsf connect\`.
`);
      }
      if (flags["verify-remote"] === true) {
        const repo = strFlag(flags, "repo") ?? detectRepoSlug(repoDir);
        const varsOut = execFileSync8("gh", ["variable", "list", "-R", repo], { cwd: repoDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 15e3 });
        const secretsOut = execFileSync8("gh", ["secret", "list", "-R", repo], { cwd: repoDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 15e3 });
        const missing = [];
        if (!/^FACTORY_APP_ID\b/m.test(varsOut)) missing.push("variable FACTORY_APP_ID");
        if (!/^FACTORY_APP_PRIVATE_KEY\b/m.test(secretsOut)) missing.push("secret FACTORY_APP_PRIVATE_KEY");
        if (harness.auth === "subscription" || harness.auth === "api_key") {
          const hasHarnessSecret = /^FACTORY_HARNESS_AUTH\b/m.test(secretsOut) || harness.driver === "claude-code" && /^ANTHROPIC_API_KEY\b/m.test(secretsOut);
          if (!hasHarnessSecret) missing.push(`secret FACTORY_HARNESS_AUTH (required for ${harness.label})`);
        }
        if (missing.length > 0) {
          throw new Error(`Factory is NOT ready \u2014 missing on GitHub (${repo}): ${missing.join(", ")}. Complete setup before opening the PR.`);
        }
      }
      process.stdout.write(`Factory configuration, sandbox/2 recipe, and guardrails/2 are valid (harness: ${harness.label}).
`);
      return 0;
    }
    default:
      process.stderr.write(`Unknown command: ${cmd}
`);
      printHelp();
      return 1;
  }
}
void main().then((code) => {
  process.exit(code);
}).catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}
`);
  process.exit(1);
});

// What a program does with the Google Maps JavaScript API, for census.ts.
//
// TypeScript knows the API from @types/google.maps, but plain JavaScript loses the types quickly
// (`var map; function init() { map = new google.maps.Map(…) }`). So on top of the checker there is a
// simple inference: every variable, property name, array and function result is a slot, slots collect
// the API types of all values that are written into them, until nothing changes any more. It ignores
// order and pools properties by name: it may see too much, but rarely.

// biome-ignore lint/suspicious/noExplicitAny: TypeScript 7 (the repository's) has no such API, so TypeScript 5's types aren't here (see census.ts)
type Any = any;
type Slot = string | object;

export type Certainty = "typed" | "flow" | "name";
export type Kind =
  | "new"
  | "extends"
  | "member"
  | "option"
  | "event"
  | "trigger"
  | "mvc-property"
  | "custom-write"
  | "custom-read"
  | "custom-option"
  | "library";
export interface Use {
  kind: Kind;
  name: string;
  how: Certainty;
  file: string;
  line: number;
}

const ARRAY_CALLBACKS = new Set(
  "forEach map filter some every find findIndex flatMap findLast each".split(" "),
);
const OBJECT_MEMBERS = new Set(
  "constructor prototype hasOwnProperty toString valueOf isPrototypeOf propertyIsEnumerable toLocaleString __proto__ call apply bind length name then catch finally".split(
    " ",
  ),
);
/** Members of the API that say nothing without a type: other libraries and the DOM have them too. */
const COMMON = new Set(
  "open close get set setMap getMap click focus show hide clear remove add load start stop route search draw query lat lng x y width height contains equals getAt getLength push pop forEach getArray setAt insertAt removeAt addListener bindTo notify unbind unbindAll setValues trigger event data results status text value name type id key url size origin anchor position map zoom center title icon label content visible options map_changed setOptions getOptions getId setId getUrl setUrl getProperty setProperty getType getGeometry addFeature getBounds getCenter getZoom setCenter setZoom setView setContent getContent setPosition getPosition setTitle getTitle setIcon getIcon setLabel setOpacity setVisible getVisible getSize extend union intersects toJSON isEmpty getPath setPath getRadius setRadius getElement maps elements rows legs steps distance duration points path location bounds features feature code message error address coords length style styles setStyle getStyle request response items types toString element marker markers index parent count color weight scale rotation offset image images format date time language region version html fields photos rating reviews website price kind mode state controls overlays layers opacity fillColor strokeColor geometry overlay panTo panBy panes tilt heading pitch from to at step month day year hours minutes hour minute periods isOpen setAttributes getAttribution setDraggable getDraggable setZIndex getZIndex setClickable getClickable setShape getShape getMapTypeId project unproject addTo".split(
    " ",
  ),
);
/** A subset of COMMON that is common in map code and still points at this API in a file that uses it. */
const MAPPY = new Set(
  "setMap getMap setCenter setZoom getZoom getCenter getBounds setContent getContent setPosition getPosition setIcon getIcon setVisible getVisible setDraggable setZIndex panTo panBy setLabel setOpacity setTitle getTitle setRadius getRadius getPath setPath extend addListener getMapTypeId".split(
    " ",
  ),
);

const MOUSE =
  /^(click|dblclick|rightclick|contextmenu|mousemove|mouseover|mouseout|mousedown|mouseup|drag|dragstart|dragend|gmp-click)$/;

export function analyse(
  ts: Any,
  program: Any,
  files: { file: Any; name: string }[],
  apiFile: string,
  recordIn: (name: string) => boolean,
): Use[] {
  const checker = program.getTypeChecker();
  const SK = ts.SyntaxKind;
  const uses: Use[] = [];
  const isApiDecl = (d: Any) => d?.getSourceFile().fileName === apiFile;

  // ---- types of the API -------------------------------------------------------------------------
  const googleType = (() => {
    const ambient = program.getSourceFile("/ambient.d.ts");
    let found: Any;
    ambient.forEachChild((s: Any) => {
      if (ts.isVariableStatement(s))
        for (const d of s.declarationList.declarations)
          if (d.name.text === "__google") found = checker.getTypeAtLocation(d.name);
    });
    return found;
  })();
  const at = program.getSourceFile(apiFile);
  const memberType = (type: Any, name: string): Any => {
    const s = checker.getPropertyOfType(type, name);
    return s && checker.getTypeOfSymbolAtLocation(s, at);
  };
  const mapsType = memberType(googleType, "maps");

  function flatten(t: Any, out: Any[] = []): Any[] {
    if (!t) return out;
    if (t.flags & (ts.TypeFlags.Union | ts.TypeFlags.Intersection))
      for (const x of t.types) flatten(x, out);
    else out.push(t);
    return out;
  }
  const typeArgs = (t: Any): Any[] =>
    t.objectFlags & ts.ObjectFlags.Reference ? checker.getTypeArguments(t) : [];
  const nameOfType = (t: Any): string | undefined => {
    const s = t.aliasSymbol && !t.symbol ? t.aliasSymbol : t.symbol;
    if (!s?.declarations?.some(isApiDecl)) return undefined;
    return checker.getFullyQualifiedName(s).replace(/^google\.maps\./, "");
  };
  const isApi = (t: Any): boolean => t === googleType || nameOfType(t) !== undefined;
  function interesting(t: Any, depth = 0): boolean {
    if (isApi(t)) return true;
    if (depth > 2) return false;
    return typeArgs(t).some((a) => flatten(a).some((x) => interesting(x, depth + 1)));
  }
  const pick = (t: Any): Any[] => flatten(t).filter((x) => interesting(x));
  function awaited(types: Any[]): Any[] {
    return types.flatMap((t) =>
      /^(Promise|PromiseLike)$/.test(t.symbol?.name ?? "") ? typeArgs(t).flatMap(pick) : [t],
    );
  }
  function elementTypes(types: Any[]): Any[] {
    return types.flatMap((t) =>
      /^(Array|ReadonlyArray|MVCArray|Set|Iterable|IterableIterator)$/.test(t.symbol?.name ?? "")
        ? typeArgs(t).flatMap(pick)
        : [],
    );
  }

  // ---- slots ------------------------------------------------------------------------------------
  const types = new Map<Slot, Set<Any>>();
  const elements = new Map<Slot, Set<Any>>();
  const written = new Map<Slot, Set<Any>>(); // expressions written into a slot
  const keyWrites = new Map<Slot, { key: string; value: Any; node: Any }[]>(); // a.key = value
  const functions = new Map<Slot, Set<Any>>();
  const instances = new Map<Slot, Set<Any>>(); // API classes a constructor function inherits from
  const thisOf = new Map<Any, Set<Any>>();
  let changed = false;
  function add(table: Map<Slot, Set<Any>>, slot: Slot | undefined, values: Iterable<Any>): void {
    if (slot === undefined) return;
    for (const v of values) {
      let set = table.get(slot);
      if (!set) {
        set = new Set();
        table.set(slot, set);
      }
      if (!set.has(v)) {
        set.add(v);
        changed = true;
      }
    }
  }
  const symbolSlots = new Map<object, Slot>();
  function slotOfSymbol(symbol: Any, name: string): Slot {
    let s = symbol;
    if (s && s.flags & ts.SymbolFlags.Alias) {
      try {
        s = checker.getAliasedSymbol(s);
      } catch {}
    }
    if (!s?.declarations?.length) return `prop:${name}`;
    const known = symbolSlots.get(s);
    if (known) return known;
    const d = s.valueDeclaration ?? s.declarations[0];
    let slot: Slot = s;
    // Top-level variables and functions of a script are properties of `window`.
    if (ts.isSourceFile(d)) slot = s;
    else if (ts.isVariableDeclaration(d) || ts.isFunctionDeclaration(d)) {
      const holder = ts.isVariableDeclaration(d) ? d.parent?.parent?.parent : d.parent;
      if (holder && ts.isSourceFile(holder) && !ts.isExternalModule(holder)) slot = `prop:${name}`;
    } else if (!ts.isParameter(d) && !ts.isBindingElement(d) && !ts.isClassDeclaration(d))
      slot = `prop:${name}`;
    symbolSlots.set(s, slot);
    return slot;
  }
  const skipWrappers = (e: Any): Any => {
    let x = e;
    while (
      x &&
      (ts.isParenthesizedExpression(x) ||
        ts.isAsExpression(x) ||
        ts.isNonNullExpression(x) ||
        ts.isTypeAssertionExpression(x) ||
        ts.isSatisfiesExpression?.(x))
    )
      x = x.expression;
    return x;
  };
  const memberName = (e: Any): string | undefined => {
    if (ts.isPropertyAccessExpression(e)) return e.name.text;
    if (ts.isElementAccessExpression(e) && e.argumentExpression) {
      const a = skipWrappers(e.argumentExpression);
      if (ts.isStringLiteralLike(a)) return a.text;
    }
    return undefined;
  };
  function slotOf(expression: Any): Slot | undefined {
    const e = skipWrappers(expression);
    if (!e) return undefined;
    if (ts.isIdentifier(e)) {
      const p = e.parent;
      const s =
        p && ts.isShorthandPropertyAssignment(p) && p.name === e
          ? checker.getShorthandAssignmentValueSymbol(p)
          : checker.getSymbolAtLocation(e);
      return slotOfSymbol(s, e.text);
    }
    const name = memberName(e);
    if (name !== undefined) return `prop:${name}`;
    if (e.kind === SK.PrivateIdentifier) return `prop:${e.text}`;
    return undefined;
  }

  // ---- evaluation -------------------------------------------------------------------------------
  const checkerTypes = new Map<Any, Any[]>();
  function checked(e: Any): Any[] {
    let t = checkerTypes.get(e);
    if (!t) {
      try {
        t = pick(checker.getTypeAtLocation(e));
      } catch {
        t = [];
      }
      checkerTypes.set(e, t);
    }
    return t;
  }
  const signatures = (t: Any, construct = false): Any[] =>
    checker.getSignaturesOfType(t, construct ? ts.SignatureKind.Construct : ts.SignatureKind.Call);
  const returns = (types: Any[], construct = false): Any[] =>
    types.flatMap((t) =>
      signatures(t, construct).flatMap((s: Any) => pick(checker.getReturnTypeOfSignature(s))),
    );
  let depth = 0;
  function evaluate(expression: Any): Any[] {
    const e = skipWrappers(expression);
    if (!e || depth > 40) return [];
    const known = checked(e);
    if (known.length) return known;
    depth++;
    try {
      return [...new Set(guess(e))];
    } finally {
      depth--;
    }
  }
  function callTargets(callee: Any): Any[] {
    const own = checked(callee);
    if (own.length) return own;
    // The type of a method isn't declared in the API's namespace, but its symbol is.
    try {
      const t = checker.getTypeAtLocation(callee);
      if (t.symbol?.declarations?.some(isApiDecl)) return [t];
    } catch {}
    const name = memberName(callee);
    if (name !== undefined) {
      const viaReceiver = evaluate(callee.expression)
        .map((t) => memberType(t, name))
        .filter(Boolean);
      if (viaReceiver.length) return viaReceiver.flatMap((t) => flatten(t));
    }
    return evaluate(callee);
  }
  const LIBRARIES: Record<string, string> = {
    core: "CoreLibrary",
    maps: "MapsLibrary",
    marker: "MarkerLibrary",
    places: "PlacesLibrary",
    geocoding: "GeocodingLibrary",
    geometry: "GeometryLibrary",
    drawing: "DrawingLibrary",
    visualization: "VisualizationLibrary",
    routes: "RoutesLibrary",
    streetView: "StreetViewLibrary",
    elevation: "ElevationLibrary",
    maps3d: "Maps3DLibrary",
    journeySharing: "JourneySharingLibrary",
  };
  const libraryTypes = new Map<string, Any>();
  at.forEachChild(function visit(n: Any) {
    if (ts.isInterfaceDeclaration(n) && n.name.text.endsWith("Library"))
      libraryTypes.set(n.name.text, checker.getTypeAtLocation(n));
    else if (ts.isModuleDeclaration(n) || ts.isModuleBlock(n)) n.forEachChild(visit);
  });
  function importedLibrary(call: Any): Any[] {
    const callee = skipWrappers(call.expression);
    const name = memberName(callee) ?? (ts.isIdentifier(callee) ? callee.text : "");
    if (name !== "importLibrary" && name !== "useMapsLibrary") return [];
    const arg = call.arguments[0];
    const library =
      arg && ts.isStringLiteralLike(arg) && libraryTypes.get(LIBRARIES[arg.text] ?? "");
    return library ? [library] : [];
  }
  function guess(e: Any): Any[] {
    switch (e.kind) {
      case SK.Identifier: {
        if (e.text === "google") return [googleType];
        const out = [...(types.get(slotOf(e) as Slot) ?? [])];
        if (!out.length && /^(g?maps|gm|googleMaps|gmapi|mapsApi|mapApi)$/.test(e.text)) {
          const p = e.parent;
          const n = p && p.expression === e ? memberName(p) : undefined;
          if (n && /^[A-Z]/.test(n) && checker.getPropertyOfType(mapsType, n)) return [mapsType];
        }
        return out;
      }
      case SK.PropertyAccessExpression:
      case SK.ElementAccessExpression: {
        const name = memberName(e);
        const receiver = evaluate(e.expression);
        if (name === undefined) {
          const slot = slotOf(e.expression);
          return [...elementTypes(receiver), ...((slot && elements.get(slot)) || [])];
        }
        if (name === "google") return [googleType];
        const direct = receiver.flatMap((t) => pick(memberType(t, name)));
        if (direct.length) return direct;
        if (receiver.some((t) => checker.getPropertyOfType(t, name))) return [];
        return name === "prototype" ? [] : [...(types.get(`prop:${name}`) ?? [])];
      }
      case SK.CallExpression: {
        const library = importedLibrary(e);
        if (library.length) return library;
        const callee = skipWrappers(e.expression);
        const out = returns(callTargets(callee));
        const slot = slotOf(callee);
        const name = memberName(callee) ?? "";
        if (/^(extend|assign|merge|defaults|freeze)$/.test(name))
          out.push(...e.arguments.flatMap((a: Any) => evaluate(a)));
        if (/^(pop|shift|at|find|get)$/.test(name) && memberName(callee) !== undefined)
          out.push(...elementsOf(callee.expression));
        if (slot) out.push(...(types.get(`ret:${slotName(slot)}`) ?? []));
        if (/^(useRef|useState|ref|shallowRef|markRaw|toRaw|unref)$/.test(calleeName(callee)))
          out.push(...e.arguments.flatMap((a: Any) => evaluate(a)));
        return out;
      }
      case SK.NewExpression: {
        const out = returns(evaluate(e.expression), true);
        const slot = slotOf(e.expression);
        if (slot) out.push(...(instances.get(slot) ?? []));
        return out;
      }
      case SK.AwaitExpression:
        return awaited(evaluate(e.expression));
      case SK.ConditionalExpression:
        return [...evaluate(e.whenTrue), ...evaluate(e.whenFalse)];
      case SK.BinaryExpression: {
        const op = e.operatorToken.kind;
        if (
          op === SK.BarBarToken ||
          op === SK.QuestionQuestionToken ||
          op === SK.AmpersandAmpersandToken
        )
          return [...evaluate(e.left), ...evaluate(e.right)];
        if (op === SK.EqualsToken || op === SK.CommaToken) return evaluate(e.right);
        return [];
      }
      case SK.ThisKeyword:
        return typesOfThis(e);
      default:
        return [];
    }
  }
  const calleeName = (callee: Any): string =>
    memberName(callee) ?? (ts.isIdentifier(callee) ? callee.text : "");
  const ids = new Map<object, number>();
  function slotName(slot: Slot): string {
    if (typeof slot === "string") return slot;
    let id = ids.get(slot);
    if (id === undefined) {
      id = ids.size;
      ids.set(slot, id);
    }
    return `#${id}`;
  }
  function elementsOf(expression: Any): Any[] {
    const e = skipWrappers(expression);
    if (!e) return [];
    const out = elementTypes(evaluate(e));
    if (ts.isArrayLiteralExpression(e))
      for (const x of e.elements)
        out.push(...(ts.isSpreadElement(x) ? elementsOf(x.expression) : evaluate(x)));
    const slot = slotOf(e);
    if (slot) out.push(...(elements.get(slot) ?? []));
    if (ts.isCallExpression(e)) {
      const name = memberName(skipWrappers(e.expression));
      if (name && /^(slice|concat|filter|reverse|sort|splice|values)$/.test(name))
        out.push(...elementsOf(skipWrappers(e.expression).expression));
      const s = slotOf(e.expression);
      if (s) out.push(...(elements.get(`ret:${slotName(s)}`) ?? []));
    }
    return out;
  }

  /** The functions an expression stands for. */
  function functionsOf(expression: Any): Any[] {
    const e = skipWrappers(expression);
    if (!e) return [];
    if (ts.isFunctionExpression(e) || ts.isArrowFunction(e)) return [e];
    if (ts.isCallExpression(e)) {
      const callee = skipWrappers(e.expression);
      if (memberName(callee) === "bind") return functionsOf(callee.expression);
      if (/^(proxy|useCallback|debounce|throttle|run)$/.test(calleeName(callee)))
        return e.arguments.flatMap(functionsOf);
      return [];
    }
    const slot = slotOf(e);
    return slot ? [...(functions.get(slot) ?? [])] : [];
  }
  /** Which constructor (its slot) a function is a method of, if any. */
  function ownerOf(fn: Any): { slot?: Slot; cls?: Any } {
    if (ts.isClassLike(fn.parent)) return { cls: fn.parent };
    let value = fn;
    if (ts.isMethodDeclaration(fn) || ts.isPropertyAssignment(fn.parent)) {
      const literal = ts.isMethodDeclaration(fn) ? fn.parent : fn.parent.parent;
      if (!ts.isObjectLiteralExpression(literal)) return {};
      value = literal;
      const p = literal.parent;
      if (ts.isCallExpression(p) && /extend|assign|inherits/i.test(calleeName(p.expression))) {
        const first = skipWrappers(p.arguments[0]);
        if (first && memberName(first) === "prototype") return { slot: slotOf(first.expression) };
      }
    }
    const p = value.parent;
    if (ts.isBinaryExpression(p) && p.right === value) {
      let left = skipWrappers(p.left);
      if (memberName(left) !== undefined && memberName(left) !== "prototype")
        left = skipWrappers(left.expression);
      if (memberName(left) === "prototype") return { slot: slotOf(left.expression) };
      const direct = slotOf(p.left);
      if (direct && instances.has(direct)) return { slot: direct };
    }
    if (ts.isFunctionDeclaration(fn) && fn.name) return { slot: slotOf(fn.name) };
    if (ts.isVariableDeclaration(p)) return { slot: slotOf(p.name) };
    return {};
  }
  function typesOfThis(node: Any): Any[] {
    let n = node.parent;
    while (n && (!ts.isFunctionLike(n) || ts.isArrowFunction(n))) {
      if (ts.isClassLike(n)) break;
      n = n.parent;
    }
    if (!n) return [];
    const out = [...(thisOf.get(n) ?? [])];
    const { slot, cls } = ts.isClassLike(n) ? { slot: undefined, cls: n } : ownerOf(n);
    if (slot) out.push(...(instances.get(slot) ?? []));
    if (cls) out.push(...baseTypes(cls));
    return out;
  }
  function baseTypes(cls: Any): Any[] {
    const base = cls.heritageClauses?.find((h: Any) => h.token === SK.ExtendsKeyword)?.types[0];
    if (!base) return [];
    const out = returns(evaluate(base.expression), true);
    const slot = slotOf(base.expression);
    if (slot) out.push(...(instances.get(slot) ?? []));
    return out;
  }

  // ---- collecting the flows ---------------------------------------------------------------------
  const edges: { slot: Slot; value: Any; unwrap?: "element" }[] = [];
  const calls: Any[] = [];
  const setters = new Map<Slot, Slot>();
  const bindings: { element: Any; source: Any }[] = [];
  const inherits: { slot: Slot; base: Any; instance: boolean }[] = [];
  const typedLiterals: { value: Any; type: Any }[] = [];
  function edge(slot: Slot | undefined, value: Any): void {
    if (slot === undefined || !value) return;
    const v = skipWrappers(value);
    edges.push({ slot, value: v });
    add(written, slot, [v]);
    if (ts.isFunctionLike(v)) add(functions, slot, [v]);
  }
  function bind(pattern: Any, source: Any): void {
    for (const el of pattern.elements) {
      if (!ts.isBindingElement(el)) continue;
      if (ts.isObjectBindingPattern(el.name) || ts.isArrayBindingPattern(el.name))
        bind(el.name, undefined);
      else bindings.push({ element: el, source });
      if (el.initializer && ts.isIdentifier(el.name)) edge(slotOf(el.name), el.initializer);
    }
  }
  /** `const [map, setMap] = useState<google.maps.Map | null>(null)`, and lists taken apart. */
  function bindList(pattern: Any, source: Any): void {
    const call = skipWrappers(source);
    const [first, second] = pattern.elements;
    const hook = call && ts.isCallExpression(call) ? calleeName(skipWrappers(call.expression)) : "";
    if (/State$/.test(hook)) {
      if (!first || !ts.isBindingElement(first) || !ts.isIdentifier(first.name)) return;
      const state = slotOf(first.name) as Slot;
      typeArgument(state, call);
      stateValue(state, call.arguments[0]);
      const setter =
        second &&
        ts.isBindingElement(second) &&
        ts.isIdentifier(second.name) &&
        slotOf(second.name);
      if (setter) setters.set(setter, state);
      return;
    }
    for (const el of pattern.elements) {
      if (!ts.isBindingElement(el)) continue;
      if (ts.isArrayBindingPattern(el.name)) bindList(el.name, undefined);
      else if (ts.isObjectBindingPattern(el.name)) bind(el.name, undefined);
      else {
        if (source) edges.push({ slot: slotOf(el.name) as Slot, value: source, unwrap: "element" });
        if (el.initializer) edge(slotOf(el.name), el.initializer);
      }
    }
  }
  /** The T of useState<T>() and useRef<T>(). */
  function typeArgument(slot: Slot | undefined, call: Any): void {
    const node = call.typeArguments?.[0];
    if (!node) return;
    const type = checker.getTypeFromTypeNode(node);
    add(types, slot, pick(type));
    add(elements, slot, elementTypes(type.isUnion?.() ? type.types : [type]));
  }
  /** What a state is set to: a value, or a function that returns it. */
  function stateValue(slot: Slot, value: Any): void {
    const v = skipWrappers(value);
    if (v && ts.isFunctionLike(v)) for (const r of returned(v)) edge(slot, r);
    else edge(slot, value);
  }
  function returned(fn: Any): Any[] {
    if (!fn.body) return [];
    if (!ts.isBlock(fn.body)) return [fn.body];
    const out: Any[] = [];
    fn.body.forEachChild(function visit(n: Any) {
      if (ts.isReturnStatement(n) && n.expression) out.push(n.expression);
      else if (!ts.isFunctionLike(n) && !ts.isClassLike(n)) n.forEachChild(visit);
    });
    return out;
  }
  function named(slot: Slot | undefined, fn: Any): void {
    if (slot === undefined) return;
    add(functions, slot, [fn]);
    for (const r of returned(fn)) edge(`ret:${slotName(slot)}`, r);
  }
  function collect(n: Any): void {
    if (ts.isVariableDeclaration(n) || ts.isPropertyDeclaration(n) || ts.isParameter(n)) {
      if (ts.isObjectBindingPattern(n.name) || ts.isArrayBindingPattern(n.name)) {
        if (ts.isArrayBindingPattern(n.name)) bindList(n.name, n.initializer);
        else bind(n.name, n.initializer);
      } else if (n.initializer) {
        edge(slotOf(n.name) ?? `prop:${n.name.text}`, n.initializer);
        const f = skipWrappers(n.initializer);
        if (ts.isFunctionLike(f)) named(slotOf(n.name), f);
      }
      if (n.type && n.initializer)
        typedLiterals.push({ value: n.initializer, type: checker.getTypeFromTypeNode(n.type) });
      if (
        ts.isVariableDeclaration(n) &&
        n.parent?.parent &&
        ts.isForOfStatement(n.parent.parent) &&
        ts.isIdentifier(n.name)
      )
        edges.push({
          slot: slotOf(n.name) as Slot,
          value: n.parent.parent.expression,
          unwrap: "element",
        });
    } else if (ts.isAsExpression(n) || ts.isTypeAssertionExpression(n))
      typedLiterals.push({ value: n.expression, type: checker.getTypeFromTypeNode(n.type) });
    else if (ts.isPropertyAssignment(n)) {
      const key =
        ts.isIdentifier(n.name) || ts.isStringLiteralLike(n.name) ? n.name.text : undefined;
      if (key !== undefined) {
        edge(`prop:${key}`, n.initializer);
        const f = skipWrappers(n.initializer);
        if (ts.isFunctionLike(f)) named(`prop:${key}`, f);
      }
    } else if (ts.isShorthandPropertyAssignment(n)) edge(`prop:${n.name.text}`, n.name);
    else if (ts.isJsxAttribute(n) && n.initializer && ts.isJsxExpression(n.initializer))
      edge(`prop:${n.name.getText()}`, n.initializer.expression);
    else if (
      (ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isGetAccessor(n)) &&
      n.name
    ) {
      const slot = ts.isIdentifier(n.name)
        ? ts.isFunctionDeclaration(n)
          ? slotOf(n.name)
          : `prop:${n.name.text}`
        : undefined;
      named(slot, n);
      if (n.type)
        for (const r of returned(n))
          typedLiterals.push({ value: r, type: checker.getTypeFromTypeNode(n.type) });
      if (ts.isGetAccessor(n)) for (const r of returned(n)) edge(slot, r);
    } else if (ts.isBinaryExpression(n) && n.operatorToken.kind === SK.EqualsToken) {
      const left = skipWrappers(n.left);
      if (ts.isElementAccessExpression(left) && memberName(left) === undefined) {
        const slot = slotOf(left.expression);
        if (slot) elementEdges.push({ slot, value: n.right });
      } else {
        const slot = slotOf(left);
        edge(slot, n.right);
        const f = skipWrappers(n.right);
        if (ts.isFunctionLike(f)) named(slot, f);
        const key = memberName(left);
        if (key !== undefined) {
          const holder = slotOf(left.expression);
          if (holder) {
            const list = keyWrites.get(holder) ?? [];
            list.push({ key, value: n.right, node: left });
            keyWrites.set(holder, list);
          }
          if (key === "prototype" && holder) {
            const v = skipWrappers(n.right);
            if (ts.isNewExpression(v)) inherits.push({ slot: holder, base: v, instance: true });
            else if (
              ts.isCallExpression(v) &&
              calleeName(skipWrappers(v.expression)) === "create"
            ) {
              const proto = skipWrappers(v.arguments[0]);
              if (proto && memberName(proto) === "prototype")
                inherits.push({ slot: holder, base: proto.expression, instance: false });
            } else if (memberName(v) === "prototype")
              inherits.push({ slot: holder, base: v.expression, instance: false });
          }
        }
      }
    } else if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
      calls.push(n);
      const args = n.arguments ?? [];
      if (ts.isCallExpression(n) && args.length >= 2) {
        // extend(Overlay, google.maps.OverlayView), $.extend(Overlay.prototype, google.maps.OverlayView.prototype)
        const strip = (x: Any) =>
          x && memberName(x) === "prototype" ? skipWrappers(x.expression) : x;
        const target = strip(skipWrappers(args[0]));
        const base = strip(skipWrappers(args[1]));
        if (/extend|inherit|mixin|assign/i.test(calleeName(skipWrappers(n.expression)))) {
          const slot = target && slotOf(target);
          if (slot && base && !ts.isObjectLiteralExpression(base))
            inherits.push({ slot, base, instance: false });
        }
      }
    }
    n.forEachChild(collect);
  }
  const elementEdges: { slot: Slot; value: Any }[] = [];
  for (const { file } of files) file.forEachChild(collect);
  for (const c of calls) {
    const slot = setters.size ? slotOf(skipWrappers(c.expression)) : undefined;
    const state = slot && setters.get(slot);
    if (state && c.arguments?.length) stateValue(state, c.arguments[0]);
  }

  const eventTypes = new Map<string, Any>();
  at.forEachChild(function visit(n: Any) {
    if ((ts.isInterfaceDeclaration(n) || ts.isClassDeclaration(n)) && n.name)
      eventTypes.set(
        checker
          .getFullyQualifiedName(checker.getSymbolAtLocation(n.name))
          .replace("google.maps.", ""),
        checker.getTypeAtLocation(n),
      );
    else if (ts.isModuleDeclaration(n) || ts.isModuleBlock(n)) n.forEachChild(visit);
  });
  const typeNamed = (name: string): Any[] => (eventTypes.has(name) ? [eventTypes.get(name)] : []);
  function eventArgument(target: string[], event: string): Any[] {
    if (event === "overlaycomplete") return typeNamed("drawing.OverlayCompleteEvent");
    const drawn = /^(marker|polygon|polyline|rectangle|circle)complete$/.exec(event)?.[1];
    if (drawn) return typeNamed(drawn[0]?.toUpperCase() + drawn.slice(1));
    if (target.includes("Data"))
      return typeNamed(MOUSE.test(event) ? "Data.MouseEvent" : "Data.AddFeatureEvent");
    if (event === "click" && target.includes("KmlLayer")) return typeNamed("KmlMouseEvent");
    if (event === "click" && target.includes("FusionTablesLayer"))
      return typeNamed("FusionTablesMouseEvent");
    if (MOUSE.test(event))
      return typeNamed(
        target.some((t) => t === "Polygon" || t === "Polyline")
          ? "PolyMouseEvent"
          : "MapMouseEvent",
      );
    return [];
  }

  interface Listener {
    targets: Any[];
    event: string | undefined;
    /** Where the event's name comes from when it isn't written in the call. */
    name: Any;
    handler: Any;
    trigger: boolean;
    node: Any;
  }
  function listenerOf(call: Any): Listener | undefined {
    const callee = skipWrappers(call.expression);
    const name = memberName(callee) ?? "";
    if (!/^(addListener|addListenerOnce|trigger|hasListeners|clearListeners)$/.test(name)) return;
    const receiver = evaluate(callee.expression);
    const isStatic = receiver.some((t) => nameOfType(t) === "event");
    if (!isStatic && !(name === "addListener" && receiver.some(isApi))) return;
    const args = call.arguments;
    const eventArg = skipWrappers(args[isStatic ? 1 : 0]);
    return {
      targets: isStatic ? evaluate(args[0]) : receiver,
      event: eventArg && ts.isStringLiteralLike(eventArg) ? eventArg.text : undefined,
      name: eventArg,
      handler: args[isStatic ? 2 : 1],
      trigger: name === "trigger",
      node: call,
    };
  }
  function setParameter(fn: Any, i: number, values: Any[], elems: Any[] = []): void {
    const p = fn.parameters[i];
    if (!p) return;
    if (ts.isIdentifier(p.name)) {
      add(types, slotOf(p.name), values);
      add(elements, slotOf(p.name), elems);
    } else if (ts.isObjectBindingPattern(p.name))
      for (const el of p.name.elements) {
        const key = el.propertyName ?? el.name;
        if (ts.isIdentifier(key) && ts.isIdentifier(el.name))
          add(
            types,
            slotOf(el.name),
            values.flatMap((t) => pick(memberType(t, key.text))),
          );
      }
  }
  /** The strings an expression can be: through constants, arguments, and lists that are walked over. */
  function stringsOf(expression: Any, depth = 0): string[] {
    const e = skipWrappers(expression);
    if (!e || depth > 5) return [];
    if (ts.isStringLiteralLike(e)) return [e.text];
    if (ts.isConditionalExpression(e))
      return [...stringsOf(e.whenTrue, depth + 1), ...stringsOf(e.whenFalse, depth + 1)];
    if (ts.isElementAccessExpression(e)) return listed(e.expression, depth + 1);
    if (!ts.isIdentifier(e)) return [];
    const out: string[] = [];
    const slot = slotOf(e);
    for (const v of (slot && written.get(slot)) || [])
      if (v !== e) out.push(...stringsOf(v, depth + 1));
    const d = checker.getSymbolAtLocation(e)?.valueDeclaration;
    if (!d) return out;
    if (ts.isVariableDeclaration(d)) {
      if (d.initializer) out.push(...stringsOf(d.initializer, depth + 1));
      const loop = d.parent?.parent;
      if (loop && ts.isForOfStatement(loop)) out.push(...listed(loop.expression, depth + 1));
      if (loop && ts.isForInStatement(loop)) out.push(...keysOf(loop.expression, depth + 1));
    }
    const walk = ts.isParameter(d) && d.parent?.parent;
    if (walk && ts.isCallExpression(walk) && walk.arguments[0] === d.parent) {
      const c = skipWrappers(walk.expression);
      if (/^(forEach|map|each)$/.test(memberName(c) ?? "") && d.parent.parameters[0] === d)
        out.push(...listed(c.expression, depth + 1));
    }
    return out;
  }
  /** What is stored under a name, for lists and tables of event names. */
  function valuesOf(expression: Any): Any[] {
    const e = skipWrappers(expression);
    if (!e || (!ts.isIdentifier(e) && memberName(e) === undefined)) return e ? [e] : [];
    const d = checker.getSymbolAtLocation(ts.isIdentifier(e) ? e : (e.name ?? e))?.valueDeclaration;
    const slot = slotOf(e);
    return [d?.initializer, ...((slot && written.get(slot)) || [])]
      .filter((v) => v && v !== e)
      .map(skipWrappers);
  }
  const listed = (e: Any, depth: number): string[] =>
    valuesOf(e).flatMap((v) => {
      if (ts.isArrayLiteralExpression(v))
        return v.elements.flatMap((x: Any) => stringsOf(x, depth));
      if (ts.isCallExpression(v) && /Object\.keys$/.test(v.expression.getText()))
        return keysOf(v.arguments[0], depth);
      if (ts.isObjectLiteralExpression(v))
        return v.properties.flatMap((p: Any) =>
          p.initializer ? stringsOf(p.initializer, depth) : [],
        );
      return [];
    });
  const keysOf = (e: Any, _depth: number): string[] =>
    valuesOf(e).flatMap((v) =>
      ts.isObjectLiteralExpression(v)
        ? v.properties.flatMap((p: Any) => (p.name?.text ? [p.name.text] : []))
        : [],
    );
  function flowCall(call: Any): void {
    const callee = skipWrappers(call.expression);
    const args: Any[] = call.arguments ?? [];
    const listener = ts.isCallExpression(call) ? listenerOf(call) : undefined;
    if (listener?.handler && !listener.trigger) {
      const names = listener.targets.map((t) => nameOfType(t) ?? "");
      for (const fn of functionsOf(listener.handler)) {
        if (listener.event) setParameter(fn, 0, eventArgument(names, listener.event));
        add(thisOf, fn, listener.targets);
      }
      return;
    }
    const name = memberName(callee);
    const targets = ts.isNewExpression(call) ? evaluate(callee) : callTargets(callee);
    for (const t of targets)
      for (const s of signatures(t, ts.isNewExpression(call)))
        s.parameters.forEach((p: Any, i: number) => {
          const arg = args[i];
          if (!arg) return;
          const fns = functionsOf(arg);
          if (!fns.length) return;
          for (const pt of flatten(checker.getTypeOfSymbolAtLocation(p, at)))
            for (const cs of signatures(pt))
              for (const fn of fns)
                cs.parameters.forEach((q: Any, j: number) => {
                  const qt = checker.getTypeOfSymbolAtLocation(q, at);
                  setParameter(fn, j, pick(qt), elementTypes(pick(qt)));
                });
        });
    if (name === "then")
      for (const fn of functionsOf(args[0]))
        setParameter(fn, 0, awaited(evaluate(callee.expression)));
    if (name === "push" || name === "unshift" || name === "add") {
      const slot = slotOf(callee.expression);
      for (const a of args) add(elements, slot, evaluate(a));
    }
    if (name && ARRAY_CALLBACKS.has(name)) {
      const index = name === "each" ? 1 : 0;
      const list = /^(\$|jQuery|_|angular)$/.test(callee.expression.text ?? "")
        ? args[0]
        : callee.expression;
      const elems = elementsOf(list);
      if (elems.length)
        for (const fn of args.flatMap(functionsOf))
          setParameter(
            fn,
            callee.expression.text === "_" || callee.expression.text === "angular" ? 0 : index,
            elems,
          );
    }
    if (name === "call" || name === "apply") {
      for (const fn of functionsOf(callee.expression)) add(thisOf, fn, evaluate(args[0]));
      return;
    }
    for (const fn of functionsOf(callee))
      args.forEach((a, i) => {
        setParameter(fn, i, evaluate(a), elementsOf(a));
        const p = fn.parameters?.[i];
        if (p && ts.isIdentifier(p.name)) {
          add(written, slotOf(p.name), [skipWrappers(a)]);
          for (const f of functionsOf(a)) add(functions, slotOf(p.name), [f]);
        }
      });
  }
  for (let round = 0; round < 8; round++) {
    changed = false;
    for (const { slot, value, unwrap } of edges) {
      if (unwrap) add(types, slot, elementsOf(value));
      else {
        add(types, slot, evaluate(value));
        add(elements, slot, elementsOf(value));
      }
    }
    for (const { slot, value } of elementEdges) add(elements, slot, evaluate(value));
    for (const { element, source } of bindings) {
      const key = element.propertyName ?? element.name;
      if (!ts.isIdentifier(key) || !ts.isIdentifier(element.name)) continue;
      const direct = source ? evaluate(source).flatMap((t) => pick(memberType(t, key.text))) : [];
      add(
        types,
        slotOf(element.name),
        direct.length ? direct : (types.get(`prop:${key.text}`) ?? []),
      );
    }
    for (const { slot, base, instance } of inherits)
      add(
        instances,
        slot,
        instance
          ? evaluate(base)
          : [...returns(evaluate(base), true), ...(instances.get(slotOf(base) as Slot) ?? [])],
      );
    for (const c of calls) flowCall(c);
    if (!changed) break;
  }

  // ---- recording --------------------------------------------------------------------------------
  const seen = new Set<string>();
  function record(kind: Kind, name: string, how: Certainty, node: Any): void {
    const file = node.getSourceFile();
    const shown = files.find((f) => f.file === file)?.name ?? file.fileName;
    if (!recordIn(shown)) return;
    const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
    const id = `${kind}|${name}|${shown}|${line}`;
    if (seen.has(id)) return;
    seen.add(id);
    uses.push({ kind, name, how, file: shown, line });
  }
  const isMethod = (s: Any) => !!(s.flags & (ts.SymbolFlags.Method | ts.SymbolFlags.Function));
  /** Owner.member, where the API declares it. */
  function declared(symbol: Any): string[] {
    const out = new Set<string>();
    for (const d of symbol.declarations ?? []) {
      if (!isApiDecl(d)) continue;
      const full = checker.getFullyQualifiedName(symbol);
      if (full.startsWith("google.maps.")) {
        out.add(full.slice("google.maps.".length));
        continue;
      }
      let p = d.parent;
      const path = [symbol.name];
      while (p && !ts.isSourceFile(p)) {
        if (p.name?.text && !ts.isPropertySignature(p)) path.unshift(p.name.text);
        p = p.parent;
      }
      out.add(path.join(".").replace(/^google\.maps\./, ""));
    }
    return [...out];
  }
  const isInterface = (t: Any) => !!(t.objectFlags & ts.ObjectFlags.Interface);
  function optionKeysFor(t: Any): Any | undefined {
    const n = nameOfType(t);
    return n && eventTypes.get(`${n}Options`);
  }
  function expectOptions(expression: Any, type: Any, node: Any, done: Set<Any>): void {
    const e = skipWrappers(expression);
    if (!e || done.has(e)) return;
    done.add(e);
    const candidates = flatten(type);
    const interfaces = candidates.filter((t) => isApi(t) && isInterface(t) && !t.isClass());
    if (ts.isArrayLiteralExpression(e)) {
      const inner = candidates.flatMap((t) => typeArgs(t));
      for (const x of e.elements)
        for (const i of inner)
          expectOptions(ts.isSpreadElement(x) ? x.expression : x, i, node, new Set(done));
      return;
    }
    const key = (name: string, value: Any, where: Any) => {
      let found = false;
      const how: Certainty =
        checked(e).length || ts.isObjectLiteralExpression(e) ? "typed" : "flow";
      // CircleOptions | CircleLiteral: one of them is enough.
      const holders = interfaces.filter((t) => checker.getPropertyOfType(t, name));
      const best = holders.find((t) => nameOfType(t)?.endsWith("Options")) ?? holders[0];
      for (const t of best ? [best] : []) {
        const s = checker.getPropertyOfType(t, name);
        if (!s) continue;
        found = true;
        for (const d of declared(s)) record("option", d, how, where);
        if (value) expectOptions(value, checker.getTypeOfSymbolAtLocation(s, at), node, done);
      }
      if (!found && interfaces.length === 1)
        record("custom-option", `${nameOfType(interfaces[0])}.${name}`, how, where);
    };
    if (ts.isObjectLiteralExpression(e)) {
      if (!interfaces.length) return;
      for (const p of e.properties) {
        if (ts.isSpreadAssignment(p)) expectOptions(p.expression, type, node, done);
        else if (p.name && (ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name)))
          key(p.name.text, ts.isShorthandPropertyAssignment(p) ? p.name : p.initializer, p);
      }
      return;
    }
    if (ts.isConditionalExpression(e)) {
      expectOptions(e.whenTrue, type, node, done);
      expectOptions(e.whenFalse, type, node, done);
      return;
    }
    if (ts.isBinaryExpression(e)) {
      expectOptions(e.left, type, node, done);
      expectOptions(e.right, type, node, done);
      return;
    }
    if (ts.isCallExpression(e)) {
      const callee = skipWrappers(e.expression);
      if (
        /^(extend|assign|merge|defaults|freeze|clone|useState|useRef|useMemo|ref|reactive)$/.test(
          calleeName(callee),
        )
      )
        for (const a of e.arguments) expectOptions(a, type, node, done);
      const slot = slotOf(callee);
      if (slot)
        for (const r of written.get(`ret:${slotName(slot)}`) ?? [])
          expectOptions(r, type, node, done);
      if (memberName(callee) === "map")
        for (const fn of e.arguments.flatMap(functionsOf))
          for (const r of returned(fn))
            for (const i of candidates.flatMap((t) => typeArgs(t))) expectOptions(r, i, node, done);
      return;
    }
    const slot = slotOf(e);
    if (!slot || !(interfaces.length || candidates.some((t) => typeArgs(t).length))) return;
    // `options` and the like are pooled by name: only follow what was written in the project.
    for (const v of written.get(slot) ?? []) expectOptions(v, type, node, done);
    if (interfaces.length) for (const w of keyWrites.get(slot) ?? []) key(w.key, w.value, w.node);
  }

  const customWrites = new Set<string>();
  const customReads: { id: string; name: string; how: Certainty; node: Any }[] = [];
  const apiMembers = new Map<string, Set<string>>(); // member name -> owners, for the fallback
  for (const [owner, t] of eventTypes) {
    if (!t.isClass?.() || owner.startsWith("maps3d.")) continue;
    for (const s of checker.getPropertiesOfType(t))
      if (s.declarations?.some(isApiDecl)) {
        const set = apiMembers.get(s.name) ?? new Set();
        set.add(declared(s)[0] ?? `${owner}.${s.name}`);
        apiMembers.set(s.name, set);
      }
  }
  // One visitor, read top to bottom.
  function visit(n: Any): void {
    const name = memberName(n);
    if (name !== undefined) {
      const receivers = evaluate(n.expression);
      const how: Certainty = checked(skipWrappers(n.expression)).length ? "typed" : "flow";
      const called = ts.isCallExpression(n.parent) && n.parent.expression === n;
      const isWrite =
        ts.isBinaryExpression(n.parent) &&
        n.parent.left === n &&
        n.parent.operatorToken.kind === SK.EqualsToken;
      const found = receivers
        .filter(isApi)
        .map((t) => ({ t, s: checker.getPropertyOfType(t, name) }))
        .filter((x) => x.s);
      let hits = found.filter((x) => isMethod(x.s) === called);
      if (!hits.length) hits = found;
      // A literal and a class at once (LatLng | LatLngLiteral): count the class.
      if (hits.some((x) => x.t.isClass?.())) hits = hits.filter((x) => x.t.isClass?.());
      for (const { s } of hits)
        for (const d of declared(s))
          if (!/^(importLibrary)$/.test(d) || called) {
            const isNamespace = s.flags & (ts.SymbolFlags.Namespace | ts.SymbolFlags.Enum);
            const isClassRef = s.flags & ts.SymbolFlags.Class;
            if (!isNamespace && !(isClassRef && ts.isNewExpression(n.parent)))
              if (!isClassRef) record("member", d, how, n);
              else if (isNamespace && !(s.flags & ts.SymbolFlags.Enum) && /^[a-z]+$/.test(d))
                record("library", d, how, n);
          }
      // A name on `google.maps` itself that the types don't know: older API (MarkerImage) or a plugin's.
      if (
        !found.length &&
        !OBJECT_MEMBERS.has(name) &&
        !isWrite &&
        /^[A-Z]\w{2,}$/.test(name) &&
        receivers.some((t) =>
          /(^|\.)maps$/.test(t.symbol ? checker.getFullyQualifiedName(t.symbol) : ""),
        )
      )
        record("custom-read", `google.maps.${name}`, "typed", n);
      if (!found.length && !OBJECT_MEMBERS.has(name)) {
        const objects = receivers.filter((t) => t.isClass?.() && isApi(t) && nameOfType(t));
        for (const t of objects) {
          const owner = nameOfType(t) as string;
          const options = optionKeysFor(t);
          if (options && checker.getPropertyOfType(options, name))
            record("mvc-property", `${owner}.${name}`, how, n);
          else if (isWrite) {
            customWrites.add(name);
            record("custom-write", `${owner}.${name}`, how, n);
          } else customReads.push({ id: name, name: `${owner}.${name}`, how, node: n });
        }
        if (!receivers.length && called) {
          const owners = apiMembers.get(name);
          if (owners && (!COMMON.has(name) || MAPPY.has(name)) && !foreign(n.expression))
            record(
              "member",
              owners.size === 1 ? ([...owners][0] as string) : `?.${name}`,
              "name",
              n,
            );
        }
      }
    }
    if (ts.isNewExpression(n)) {
      const targets = evaluate(n.expression);
      for (const t of targets) {
        const own = returns([t], true).map(nameOfType).find(Boolean);
        if (own)
          record("new", own, checked(skipWrappers(n.expression)).length ? "typed" : "flow", n);
      }
    }
    if (ts.isClassLike(n))
      for (const t of baseTypes(n)) {
        const own = nameOfType(t);
        if (!own) continue;
        record("extends", own, "typed", n);
        for (const m of n.members)
          if (m.name?.text && checker.getPropertyOfType(t, m.name.text))
            record("member", `${own}.${m.name.text} (overridden)`, "typed", m);
      }
    if (ts.isCallExpression(n)) {
      const l = listenerOf(n);
      const events = l ? (l.event ? [l.event] : [...new Set(stringsOf(l.name))]) : [];
      for (const event of events.filter((x) => /^[a-z][\w-]+$/i.test(x))) {
        if (!l) break;
        const names = [...new Set(l.targets.filter(isApi).map((t) => nameOfType(t)))].filter(
          Boolean,
        );
        for (const target of names.length ? names : ["?"]) {
          // A name that came in through a variable may belong to another class with the same helper.
          if (!l.event && target !== "?" && !canFire(target as string, event)) continue;
          record(
            l.trigger ? "trigger" : "event",
            `${target}:${event}`,
            names.length ? "flow" : "name",
            n,
          );
        }
      }
      const callee = skipWrappers(n.expression);
      if (/^(importLibrary|useMapsLibrary)$/.test(calleeName(callee)) && n.arguments[0]) {
        const a = n.arguments[0];
        if (ts.isStringLiteralLike(a)) record("library", `importLibrary(${a.text})`, "typed", n);
      }
    }
    if (ts.isObjectBindingPattern(n)) {
      const source = n.parent.initializer;
      if (source)
        for (const t of evaluate(source).filter(isApi))
          for (const el of n.elements) {
            const key = el.propertyName ?? el.name;
            const s = ts.isIdentifier(key) && checker.getPropertyOfType(t, key.text);
            if (s && !(s.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Namespace)))
              for (const d of declared(s))
                if (!/Library\./.test(d)) record("member", d, "flow", el);
          }
    }
    n.forEachChild(visit);
  }
  /** Does the API fire this on that class? Names it doesn't know are the project's own and pass. */
  function canFire(target: string, event: string): boolean {
    const on = (re: RegExp) => re.test(target);
    if (/^(closeclick|close|domready|headerContent_changed)$/.test(event))
      return on(/^InfoWindow$/);
    if (
      /^(idle|tilesloaded|bounds_changed|projection_changed|zoom_changed|center_changed|heading_changed|tilt_changed|maptypeid_changed|resize)$/.test(
        event,
      )
    )
      return (
        on(/^Map$/) ||
        (event === "bounds_changed" && on(/^Rectangle$/)) ||
        (event === "center_changed" && on(/^Circle$/))
      );
    if (/^(animation|icon|shape|flat|cursor|title|clickable|draggable)_changed$/.test(event))
      return on(/^Marker$/);
    if (/^(drag|dragstart|dragend)$/.test(event))
      return on(/^(Map|Marker|Polyline|Polygon|Rectangle|Circle|marker\.\w+)$/);
    if (/^(dblclick|rightclick|contextmenu|mouse(down|up|over|out|move|enter))$/.test(event))
      return on(/^(Map|Marker|Polyline|Polygon|Rectangle|Circle|Data|GroundOverlay|marker\.\w+)$/);
    if (/^(gmp-)?click$/.test(event))
      return !on(/^(InfoWindow|visualization|LatLng|places|Directions)/);
    return true;
  }
  /** Clearly another map library's object (`L.map`, `mapboxgl`, …). */
  function foreign(expression: Any): boolean {
    const text = skipWrappers(expression).getText().slice(0, 200);
    if (/^(L|mapboxgl|maplibregl|ol|BMap|AMap|Microsoft|ymaps|jQuery)\b|^\$/.test(text))
      return true;
    const slot = slotOf(expression);
    for (const v of (slot && written.get(slot)) || [])
      if (
        /^(new )?(L|mapboxgl|maplibregl|ol|BMap|AMap|Microsoft|ymaps)\./.test(
          v.getText().slice(0, 60),
        )
      )
        return true;
    return false;
  }
  for (const { file } of files) file.forEachChild(visit);
  for (const c of calls) {
    const isNew = ts.isNewExpression(c);
    const targets = isNew ? evaluate(c.expression) : callTargets(skipWrappers(c.expression));
    for (const t of targets)
      for (const s of signatures(t, isNew))
        if (s.declaration && isApiDecl(s.declaration))
          s.parameters.forEach((p: Any, i: number) => {
            const arg = c.arguments?.[i];
            if (arg) expectOptions(arg, checker.getTypeOfSymbolAtLocation(p, at), c, new Set());
          });
  }
  for (const { value, type } of typedLiterals)
    if (flatten(type).some((t) => isApi(t) || typeArgs(t).some(isApi)))
      expectOptions(value, type, value, new Set());
  for (const { slot, base } of inherits) {
    const own = [...(instances.get(slot) ?? [])];
    for (const t of own) {
      const n = nameOfType(t);
      if (!n) continue;
      record("extends", n, "flow", base);
      const overridden = new Set<string>();
      for (const w of keyWrites.get("prop:prototype") ?? [])
        if (slotOf(skipWrappers(w.node.expression).expression) === slot) overridden.add(w.key);
      for (const v of written.get("prop:prototype") ?? [])
        if (ts.isObjectLiteralExpression(v))
          for (const p of v.properties) if (p.name?.text) overridden.add(p.name.text);
      for (const m of overridden)
        if (checker.getPropertyOfType(t, m))
          record("member", `${n}.${m} (overridden)`, "flow", base);
    }
  }
  // Reading a member the API doesn't have and the project never writes: an older or a private one.
  for (const r of customReads)
    if (!customWrites.has(r.id)) record("custom-read", r.name, r.how, r.node);
  return uses;
}

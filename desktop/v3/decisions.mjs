// Structural recovery, not a statement of the owner's intent.
export function resolveChoice(q, answer) {
  if (typeof q !== "string" || !q.trim() || Buffer.byteLength(q) > 65536)
    return { gap: "size" };
  const segments = q
    .normalize("NFKC")
    .replace(/\r\n?/g, "\n")
    .replace(/\*\*/g, "")
    .split("\n");
  const options = [];
  let fenced = false;
  for (const [n, s] of segments.entries()) {
    if (/^\s*(?:```|~~~)/u.test(s)) {
      fenced = !fenced;
      segments[n] = "";
      continue;
    }
    if (fenced || /^\s*>/.test(s)) {
      segments[n] = "";
      continue;
    }
    const m =
      /^\s*(?:[-*+•]\s+|#{1,4}\s+)?(?:方案|选项|路线|选择|备选)?\s*[([【]?([A-F])(?:[.)、:\]】]|(?=\s|\())\s*(.+?)\s*$/u.exec(
        s,
      );
    if (m) options.push({ id: m[1], body: m[2].trim(), n });
  }
  if (!options.length) {
    for (const [n, s] of segments.entries()) {
      const m = /^\s*\|\s*([A-F])(?:\([^|]{1,24}\))?\s*\|\s*([^|]+)\|/.exec(s);
      if (m) options.push({ id: m[1], body: m[2].trim(), n });
    }
  }
  if (!options.length) {
    const groups = [];
    for (const [n, s] of segments.entries()) {
      const hits = [...s.matchAll(/(?:^|[\s:,;])([A-F])[)\]:、]\s*/g)];
      if (hits.length > 1)
        groups.push(
          hits.map((x, i) => ({
            id: x[1],
            body: s.slice(x.index + x[0].length, hits[i + 1]?.index).trim(),
            n,
          })),
        );
    }
    if (groups.length === 1) options.push(...groups[0]);
  }
  if (options[0]?.id === "B" && options[1]?.id === "C") {
    let n = options[0].n - 1;
    while (n > 0 && !segments[n].trim()) n--;
    const m =
      /^(?=.{1,30}\s+A:)(?=.*(?:推荐|建议|选择|方案|选项|路线|默认|采用|倾向|首选)).{1,30}\s+A:\s*(.+)$/.exec(
        segments[n] ?? "",
      );
    if (m) options.unshift({ id: "A", body: m[1].trim(), n });
  }
  const shape = options.map((o) => o.id).join("");
  if (!/^AB(?:C(?:D(?:E(?:F)?)?)?)?$/.test(shape))
    return { gap: "labels", shape: shape.slice(0, 10) };
  const title =
    segments.slice(0, options[0].n).join("\n").trim() ||
    (options[0].n === 0 ? segments[0].match(/^(.+?)\bA[):]/)?.[1]?.trim() : "");
  const selected = options.find((o) => o.id === answer);
  if (
    !title ||
    !selected ||
    options.some((o) => !o.body) ||
    new Set(options.map((o) => o.body)).size !== options.length
  )
    return { gap: "ambiguous", shape };
  return { shape, selected, title, options };
}

// Keep natural language history local. It never substitutes for a submitted
// decision ID or an acceptance receipt.
export function choiceLabel(text) {
  const m = /^(?:我?选(?:择)?\s*)?([A-F])[。！!.\s]*$/iu.exec(text.trim());
  return m?.[1].toUpperCase();
}
export function pairRisk(text) {
  if (
    /授权|权限|确认执行|批准|允许.{0,15}(?:写|发|执行)|approve|permission|consent/iu.test(
      text,
    )
  )
    return "approval";
  if (
    /第\s*\d+\s*题|\d+\s*\/\s*\d+|问卷|盲评|测评|答题|题目|quiz|survey/iu.test(
      text,
    )
  )
    return "survey";
  if (/推荐|建议|recommend|suggest/iu.test(text)) return "suggested";
  return "unknown";
}

// Keep the adapter's wire values separate from the labels and opaque choices
// sent to the renderer. A schema is accepted in full or declined in full.
const record = (v) => v && typeof v === "object" && !Array.isArray(v);
const string = (v, limit = 65536) =>
  typeof v === "string" && !!v.trim() && v.length <= limit && !v.includes("\0");
const keyOK = (v) =>
  string(v, 160) &&
  !/[\r\n]/.test(v) &&
  !(v in Object.prototype) &&
  v !== "prototype";
const unique = (values) => new Set(values).size === values.length;
const requireValid = (ok) => {
  if (!ok) throw Error("问题或答复不符合原生表单约束");
};
const primitive = (type, v) =>
  type === "boolean"
    ? typeof v === "boolean"
    : type === "integer"
      ? Number.isSafeInteger(v)
      : type === "number"
        ? Number.isFinite(v)
        : type === "string" && string(v);

function choices(items) {
  requireValid(Array.isArray(items) && items.length <= 128);
  requireValid(
    items.every(
      (o) =>
        keyOK(o.id) &&
        string(o.label, 2048) &&
        (o.description == null ||
          (typeof o.description === "string" && o.description.length <= 4096)),
    ),
  );
  requireValid(
    unique(items.map((o) => o.id)) &&
      unique(items.map((o) => o.label.trim().normalize("NFKC"))),
  );
  return items.map((o) => ({ ...o, title: o.label }));
}

function codexFields(questions, revision) {
  requireValid(
    Array.isArray(questions) && questions.length && questions.length <= 16,
  );
  const fields = questions.map((q, n) => {
    requireValid(
      keyOK(q?.id) &&
        string(q.question) &&
        !q.isSecret &&
        (q.options == null || Array.isArray(q.options)),
    );
    const options = choices(
      (q.options ?? []).map((o, i) => ({
        id: o.id ?? o.optionId ?? [revision, n, i].join("."),
        label: o.label,
        value: o.label,
        description: o.description,
      })),
    );
    return {
      name: q.id,
      title: q.question,
      description: q.header,
      type: "string",
      required: true,
      options,
      allowText: !options.length || q.isOther === true,
    };
  });
  requireValid(unique(fields.map((f) => f.name)));
  return fields;
}

function formField(name, spec, required, revision, index) {
  requireValid(keyOK(name) && record(spec) && !spec.isSecret);
  const array = spec.type === "array";
  const item = array ? spec.items : spec;
  if (array) requireValid(!spec.oneOf && !spec.anyOf && !spec.enum);
  requireValid(record(item));
  for (const s of new Set([spec, item])) {
    requireValid(
      Object.keys(s).every((k) =>
        [
          "type",
          "title",
          "description",
          "default",
          "enum",
          "enumNames",
          "oneOf",
          "anyOf",
          "minLength",
          "maxLength",
          "minimum",
          "maximum",
          "items",
          "minItems",
          "maxItems",
          "uniqueItems",
        ].includes(k),
      ),
    );
  }
  const variants = item.oneOf ?? (array ? item.anyOf : undefined);
  requireValid(!(item.oneOf && item.anyOf) && (array || !item.anyOf));
  const type = item.type ?? (variants ? "string" : undefined);
  requireValid(["string", "boolean", "integer", "number"].includes(type));
  if (variants)
    requireValid(
      Array.isArray(variants) &&
        variants.every(
          (v) =>
            record(v) &&
            Object.keys(v).every((k) =>
              ["const", "title", "description", "type"].includes(k),
            ) &&
            (!v.type || v.type === type),
        ),
    );
  const values = variants ? variants.map((v) => v.const) : item.enum;
  requireValid(!(variants && item.enum) && (!array || values));
  if (item.enumNames)
    requireValid(
      Array.isArray(item.enumNames) && item.enumNames.length === values?.length,
    );
  if (values !== undefined)
    requireValid(
      Array.isArray(values) &&
        values.length > 0 &&
        values.every((v) => primitive(type, v)) &&
        unique(values),
    );
  const options = choices(
    (values ?? []).map((v, i) => ({
      id: typeof v === "string" ? v : [revision, index, i].join("."),
      value: v,
      label: variants?.[i].title ?? item.enumNames?.[i] ?? String(v),
      description: variants?.[i].description,
    })),
  );
  const field = {
    name,
    title: spec.title ?? name,
    description: spec.description,
    required,
    type: spec.type ?? type,
    options,
    allowText: !array && !options.length && type === "string",
  };
  requireValid(
    string(field.title, 2048) &&
      (field.description == null || typeof field.description === "string"),
  );
  for (const k of [
    "minimum",
    "maximum",
    "minLength",
    "maxLength",
    "minItems",
    "maxItems",
  ]) {
    const value = k.endsWith("Items") ? spec[k] : item[k];
    if (value === undefined) continue;
    requireValid(
      k.endsWith("imum")
        ? Number.isFinite(value)
        : Number.isSafeInteger(value) && value >= 0,
    );
    field[k] = value;
  }
  if (array) field.itemType = type;
  return field;
}

function formFields(params, revision) {
  const schema = params.requestedSchema;
  requireValid(
    (params.mode ?? "form") === "form" &&
      !params.url &&
      schema?.type === "object" &&
      record(schema.properties) &&
      Object.keys(schema).every((k) =>
        [
          "type",
          "properties",
          "required",
          "additionalProperties",
          "title",
          "description",
          "$schema",
        ].includes(k),
      ),
  );
  const entries = Object.entries(schema.properties);
  const required = schema.required ?? [];
  requireValid(
    entries.length > 0 &&
      entries.length <= 32 &&
      Array.isArray(required) &&
      unique(required) &&
      required.every((k) => Object.hasOwn(schema.properties, k)),
  );
  const fields = entries.map(([name, spec], i) =>
    formField(name, spec, required.includes(name), revision, i),
  );
  for (const other of fields.filter((f) => f.name.endsWith("_other"))) {
    const parent = fields.find((f) => f.name + "_other" === other.name);
    requireValid(
      parent?.options.length &&
        parent.type === "string" &&
        other.allowText &&
        !other.required,
    );
    parent.other = other.name;
    parent.allowText = !parent.required;
    other.companionOf = parent.name;
  }
  return fields;
}

const codexInput = "item/tool/requestUserInput";
const interaction = "session/request_permission";
export function normalizeNativeQuestion(
  method,
  params,
  { id, revision = 1 } = {},
) {
  try {
    requireValid(
      Number.isSafeInteger(revision) && revision > 0 && record(params),
    );
    const base = {
      id,
      revision,
      step: 0,
      method,
      returnMode: "rpc",
      kind: "question",
    };
    if (method === interaction) {
      const t = params.toolCall;
      requireValid(
        /^interaction_[\w.-]+$/.test(t?.toolCallId) &&
          string(t.title) &&
          (!t.kind || t.kind === "other") &&
          Object.keys(t).every((k) =>
            ["toolCallId", "kind", "title", "status"].includes(k),
          ) &&
          Object.keys(params).every((k) =>
            ["sessionId", "toolCall", "options"].includes(k),
          ) &&
          Array.isArray(params.options) &&
          params.options.length >= 2 &&
          params.options.every(
            (o) =>
              ["allow_once", "reject_once"].includes(o.kind) &&
              Object.keys(o).every((k) =>
                ["optionId", "kind", "name"].includes(k),
              ),
          ) &&
          /[?？]|选择|选项|方案|格式|语言|choose|select/iu.test(t.title) &&
          !/权限|批准|授权|执行命令|发布|删除|付款|\b(approve|permission|execute|access|delete|deploy)\b/i.test(
            t.title,
          ),
      );
      const options = choices(
        params.options.map((o) => ({ id: o.optionId, label: o.name })),
      );
      return { ...base, title: t.title, allowText: false, options };
    }
    if (
      ![
        codexInput,
        "mcpServer/elicitation/request",
        "elicitation/create",
      ].includes(method)
    )
      return;
    const fields =
      method === codexInput
        ? codexFields(params.questions, revision)
        : formFields(params, revision);
    const main = fields.filter((f) => !f.companionOf);
    const simple = main.length === 1 && main[0].type === "string";
    return {
      ...base,
      fields,
      complex: !simple,
      title: simple ? main[0].title : (params.message ?? "请填写以下问题"),
      detail: simple ? (main[0].description ?? "") : "",
      options: simple ? main[0].options : [],
      allowText: simple && main[0].allowText,
    };
  } catch {
    return undefined;
  }
}

function fieldValue(field, value) {
  if (field.type === "array") {
    requireValid(
      Array.isArray(value) &&
        value.length >= (field.minItems ?? (field.required ? 1 : 0)) &&
        value.length <= (field.maxItems ?? field.options.length) &&
        unique(value),
    );
    return Array.from(value, (v) =>
      fieldValue({ ...field, type: field.itemType }, v),
    );
  }
  const choice = field.options.find((o) => o.id === value);
  if (field.options.length) requireValid(choice);
  const raw = choice ? choice.value : value;
  requireValid(primitive(field.type, raw));
  if (typeof raw === "number")
    requireValid(
      raw >= (field.minimum ?? -Infinity) && raw <= (field.maximum ?? Infinity),
    );
  if (typeof raw === "string") {
    const size = [...raw].length;
    requireValid(
      size >= (field.minLength ?? 0) && size <= (field.maxLength ?? 65536),
    );
  }
  return raw;
}

export function validateAnswer(q, input) {
  if (input.answers != null) {
    requireValid(input.values == null || input.values === input.answers);
    input = { ...input, values: input.answers };
  }
  const supplied = ["optionId", "text", "values"].filter(
    (k) => input[k] != null,
  );
  requireValid(supplied.length === (input.cancelled === true ? 0 : 1));
  if (input.cancelled === true) return { cancelled: true };
  if (input.optionId != null) {
    requireValid(
      !q.complex &&
        q.options?.filter((o) => o.id === input.optionId).length === 1,
    );
    if (q.fields?.length && !q.research)
      fieldValue(
        q.fields.find((f) => !f.companionOf),
        input.optionId,
      );
    return { optionId: input.optionId };
  }
  if (input.text != null) {
    requireValid(
      q.kind !== "permission" &&
        q.allowText === true &&
        !q.complex &&
        string(input.text),
    );
    const f = q.fields?.find((f) => !f.companionOf);
    if (f && q.method !== codexInput)
      fieldValue(
        f.other ? q.fields.find((o) => o.name === f.other) : f,
        input.text,
      );
    return { text: input.text };
  }
  requireValid(
    q.kind === "question" && q.fields?.length && record(input.values),
  );
  formContent(q, input);
  return { values: input.values };
}

function formContent(q, input) {
  const first = q.fields.find((f) => !f.companionOf);
  const values =
    input.values ??
    (input.optionId != null
      ? { [first.name]: input.optionId }
      : { [first.other ?? first.name]: input.text });
  requireValid(
    Object.keys(values).length &&
      Object.keys(values).every((k) => q.fields.some((f) => f.name === k)),
  );
  const content = {};
  for (const f of q.fields) {
    if (!Object.hasOwn(values, f.name)) {
      requireValid(!f.required);
      continue;
    }
    const value = values[f.name];
    if (f.companionOf) requireValid(!Object.hasOwn(values, f.companionOf));
    if (q.method === codexInput && record(value)) {
      const answer = validateAnswer({ ...f, kind: "question" }, value);
      requireValid(!answer.cancelled);
      content[f.name] = answer.text ?? fieldValue(f, answer.optionId);
    } else if (q.method === codexInput && input.text != null) {
      content[f.name] = input.text;
    } else content[f.name] = fieldValue(f, value);
  }
  return content;
}

// Only invoke at the adapter boundary, using the host-held question snapshot.
export function nativeAnswer(q, input) {
  const answer = validateAnswer(q, input);
  if (q.method === interaction)
    return {
      outcome: answer.cancelled
        ? { outcome: "cancelled" }
        : { outcome: "selected", optionId: answer.optionId },
    };
  if (q.method === codexInput) {
    if (answer.cancelled) return { answers: {} };
    const entries = Object.entries(formContent(q, answer));
    return {
      answers: Object.fromEntries(
        entries.map(([key, v]) => [key, { answers: [v] }]),
      ),
    };
  }
  requireValid(
    ["mcpServer/elicitation/request", "elicitation/create"].includes(q.method),
  );
  const result = answer.cancelled
    ? { action: "cancel" }
    : { action: "accept", content: formContent(q, answer) };
  return q.method === "mcpServer/elicitation/request"
    ? { content: null, ...result, _meta: null }
    : result;
}

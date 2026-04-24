// Figma Plugin - Main Code
// Bulk generate all variant combinations from a component set

figma.showUI(__html__, { width: 360, height: 600, title: "Component States Generator" });

figma.ui.onmessage = async (msg) => {
  if (msg.type === "get-selection") {
    handleGetSelection();
  } else if (msg.type === "generate") {
    await handleGenerate(msg);
  } else if (msg.type === "cancel") {
    figma.closePlugin();
  }
};

figma.on("selectionchange", () => {
  handleGetSelection();
});

function handleGetSelection() {
  const selection = figma.currentPage.selection;

  for (const node of selection) {
    const info = getComponentInfo(node);
    if (info) {
      figma.ui.postMessage({ type: "selection-update", component: info });
      return;
    }
  }

  figma.ui.postMessage({ type: "selection-update", component: null });
}

function getComponentSetNode(node) {
  if (node.type === "COMPONENT_SET") return node;
  if (node.type === "COMPONENT" && node.parent && node.parent.type === "COMPONENT_SET") return node.parent;
  if (node.type === "INSTANCE") {
    const master = node.mainComponent;
    if (!master) return null;
    if (master.parent && master.parent.type === "COMPONENT_SET") return master.parent;
    // single component instance
    return master;
  }
  if (node.type === "COMPONENT") return node;
  return null;
}

function getComponentInfo(node) {
  const target = getComponentSetNode(node);
  if (!target) return null;

  if (target.type === "COMPONENT") {
    // Single component, no variants
    return {
      id: target.id,
      name: target.name,
      type: "COMPONENT",
      properties: [],
      totalCombinations: 1,
    };
  }

  // COMPONENT_SET: extract variant properties from componentPropertyDefinitions
  const propDefs = target.componentPropertyDefinitions || {};
  const properties = [];

  for (const [key, def] of Object.entries(propDefs)) {
    const displayName = key.includes("#") ? key.slice(0, key.indexOf("#")) : key;
    if (def.type === "VARIANT") {
      properties.push({
        key,
        name: displayName,
        type: "VARIANT",
        values: def.variantOptions || [],
      });
    } else if (def.type === "BOOLEAN") {
      properties.push({
        key,
        name: displayName,
        type: "BOOLEAN",
        values: ["true", "false"],
      });
    } else if (def.type === "TEXT") {
      properties.push({
        key,
        name: displayName,
        type: "TEXT",
        values: [def.defaultValue || ""],
      });
    }
    // INSTANCE_SWAP — skip for combination purposes
  }

  // Calculate actual existing variants from children
  const variantChildren = target.children.filter(c => c.type === "COMPONENT");

  // Build total combinations from variant properties only
  const variantProps = properties.filter(p => p.type === "VARIANT");
  const totalCombinations = variantChildren.length;

  return {
    id: target.id,
    name: target.name,
    type: "COMPONENT_SET",
    properties,
    variantCount: variantChildren.length,
    totalCombinations,
  };
}

async function handleGenerate(msg) {
  const { componentId, enabledProps, colGap, rowGap, placeInFrame, frameName, groupByProp } = msg;

  figma.ui.postMessage({ type: "generating", status: true });

  try {
    const sourceNode = figma.getNodeById(componentId);
    if (!sourceNode) {
      figma.ui.postMessage({ type: "error", message: "Component not found. Please re-select." });
      figma.ui.postMessage({ type: "generating", status: false });
      return;
    }

    if (sourceNode.type === "COMPONENT") {
      // Single component — just create one instance
      const instance = sourceNode.createInstance();
      placeInstances([instance], 1, colGap, rowGap, placeInFrame, frameName);
      figma.ui.postMessage({ type: "done", count: 1 });
      figma.ui.postMessage({ type: "generating", status: false });
      return;
    }

    const variantChildren = sourceNode.children.filter(c => c.type === "COMPONENT");

    // Build combinations based on enabled properties
    // enabledProps: { [propKey]: true/false }
    // For enabled props, we include all their values in the cartesian product
    // For disabled props, we ignore them (use whatever is in the first matching variant)

    const propDefs = sourceNode.componentPropertyDefinitions || {};
    const enabledVariantProps = [];

    const enabledBooleanProps = [];

    for (const [key, def] of Object.entries(propDefs)) {
      if (!enabledProps[key]) continue;
      if (def.type === "VARIANT") {
        const allValues = def.variantOptions || [];
        const selectedValues = Array.isArray(enabledProps[key]) && enabledProps[key].length > 0
          ? enabledProps[key]
          : allValues;
        enabledVariantProps.push({ key, values: selectedValues });
      } else if (def.type === "BOOLEAN") {
        const allValues = ["true", "false"];
        const selectedValues = Array.isArray(enabledProps[key]) && enabledProps[key].length > 0
          ? enabledProps[key]
          : allValues;
        enabledBooleanProps.push({ key, values: selectedValues });
      }
    }

    // Step 1: find matching variant children by VARIANT props only
    let variantCombinations;
    if (enabledVariantProps.length === 0) {
      // No VARIANT props selected — use just the first variant child as the base
      variantCombinations = variantChildren.length > 0
        ? [{ component: variantChildren[0], variantCombo: {} }]
        : [];
    } else {
      const allCombos = cartesian(enabledVariantProps.map(p => p.values));
      variantCombinations = [];
      for (const combo of allCombos) {
        const propMap = {};
        for (let i = 0; i < enabledVariantProps.length; i++) {
          propMap[enabledVariantProps[i].key] = combo[i];
        }
        const match = findMatchingVariant(variantChildren, propMap);
        if (match) {
          variantCombinations.push({ component: match, variantCombo: propMap });
        }
      }
    }

    // Step 2: cross with BOOLEAN props
    let combinations;
    if (enabledBooleanProps.length === 0) {
      combinations = variantCombinations.map(vc => ({ component: vc.component, variantCombo: vc.variantCombo, booleanCombo: {} }));
    } else {
      const boolCombos = cartesian(enabledBooleanProps.map(p => p.values));
      combinations = [];
      for (const vc of variantCombinations) {
        for (const bCombo of boolCombos) {
          const booleanCombo = {};
          for (let i = 0; i < enabledBooleanProps.length; i++) {
            booleanCombo[enabledBooleanProps[i].key] = bCombo[i];
          }
          combinations.push({ component: vc.component, variantCombo: vc.variantCombo, booleanCombo });
        }
      }
    }

    if (combinations.length === 0) {
      figma.ui.postMessage({ type: "error", message: "No matching variants found for the selected properties." });
      figma.ui.postMessage({ type: "generating", status: false });
      return;
    }

    // Group by a property if requested
    let groups = null;
    if (groupByProp && enabledVariantProps.find(p => p.key === groupByProp)) {
      const groupPropDef = enabledVariantProps.find(p => p.key === groupByProp);
      groups = {};
      for (const v of groupPropDef.values) {
        groups[v] = combinations.filter(c => c.variantCombo[groupByProp] === v);
      }
    }

    // Helper to apply boolean props to an instance
    function applyBooleanProps(instance, booleanCombo) {
      if (Object.keys(booleanCombo).length === 0) return;
      const props = {};
      for (const [k, v] of Object.entries(booleanCombo)) {
        props[k] = v === "true";
      }
      try { instance.setProperties(props); } catch (e) { /* ignore */ }
    }

    // Create instances
    if (groups) {
      // Pass boolean combo info along for grouped generation
      await generateGrouped(groups, groupByProp, colGap, rowGap, placeInFrame, frameName, applyBooleanProps);
    } else {
      const instances = combinations.map(c => {
        const inst = c.component.createInstance();
        applyBooleanProps(inst, c.booleanCombo);
        return inst;
      });
      placeInstances(instances, Math.ceil(Math.sqrt(instances.length)), colGap, rowGap, placeInFrame, frameName);
      figma.ui.postMessage({ type: "done", count: instances.length });
    }

  } catch (err) {
    figma.ui.postMessage({ type: "error", message: err.message || "An error occurred." });
  }

  figma.ui.postMessage({ type: "generating", status: false });
}

function findMatchingVariant(variants, propMap) {
  // Normalize propMap keys: strip the "#xxx" suffix that Figma appends to property keys
  const normalizedPropMap = {};
  for (const [k, val] of Object.entries(propMap)) {
    const displayKey = k.includes("#") ? k.slice(0, k.indexOf("#")) : k;
    normalizedPropMap[displayKey] = val;
  }

  // Find the variant whose name contains all key=value pairs
  for (const v of variants) {
    const vProps = parseVariantProperties(v.name);
    let match = true;
    for (const [k, val] of Object.entries(normalizedPropMap)) {
      if (vProps[k] !== val) {
        match = false;
        break;
      }
    }
    if (match) return v;
  }
  return null;
}

function parseVariantProperties(name) {
  const props = {};
  const parts = name.split(",");
  for (const part of parts) {
    const eqIdx = part.indexOf("=");
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    const value = part.slice(eqIdx + 1).trim();
    if (key) props[key] = value;
  }
  return props;
}

function cartesian(arrays) {
  if (arrays.length === 0) return [[]];
  const [first, ...rest] = arrays;
  const restCombos = cartesian(rest);
  const result = [];
  for (const val of first) {
    for (const combo of restCombos) {
      result.push([val, ...combo]);
    }
  }
  return result;
}

function placeInstances(instances, columns, colGap, rowGap, placeInFrame, frameName) {
  if (instances.length === 0) return;

  const cols = Math.max(1, columns);
  const iW = instances[0].width;
  const iH = instances[0].height;

  for (let i = 0; i < instances.length; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    instances[i].x = col * (iW + colGap);
    instances[i].y = row * (iH + rowGap);
  }

  const rows = Math.ceil(instances.length / cols);
  const totalW = cols * iW + (cols - 1) * colGap;
  const totalH = rows * iH + (rows - 1) * rowGap;
  const center = figma.viewport.center;

  let resultNode;

  if (placeInFrame) {
    const frame = figma.createFrame();
    frame.name = frameName || "Instances";
    frame.resize(totalW, totalH);
    frame.fills = [];
    frame.clipsContent = false;
    for (const inst of instances) frame.appendChild(inst);
    frame.x = center.x - totalW / 2;
    frame.y = center.y - totalH / 2;
    resultNode = frame;
  } else {
    const offsetX = center.x - totalW / 2;
    const offsetY = center.y - totalH / 2;
    for (const inst of instances) {
      inst.x += offsetX;
      inst.y += offsetY;
      figma.currentPage.appendChild(inst);
    }
    resultNode = null;
  }

  if (resultNode) {
    figma.currentPage.selection = [resultNode];
    figma.viewport.scrollAndZoomIntoView([resultNode]);
  } else {
    figma.currentPage.selection = instances;
    figma.viewport.scrollAndZoomIntoView(instances);
  }
}

async function generateGrouped(groups, groupByProp, colGap, rowGap, placeInFrame, frameName, applyBooleanProps) {
  const groupKeys = Object.keys(groups);
  const center = figma.viewport.center;
  const outerGap = 40;
  let cursorX = 0;

  const outerFrame = placeInFrame ? figma.createFrame() : null;
  if (outerFrame) {
    outerFrame.name = frameName || "Instances";
    outerFrame.fills = [];
    outerFrame.clipsContent = false;
  }

  let totalInstances = 0;

  for (const groupKey of groupKeys) {
    const combos = groups[groupKey];
    if (combos.length === 0) continue;

    const instances = combos.map(c => {
      const inst = c.component.createInstance();
      if (applyBooleanProps) applyBooleanProps(inst, c.booleanCombo || {});
      return inst;
    });
    totalInstances += instances.length;

    const cols = instances.length; // all in one row per group
    const iW = instances[0].width;
    const iH = instances[0].height;

    for (let i = 0; i < instances.length; i++) {
      instances[i].x = cursorX + i * (iW + colGap);
      instances[i].y = 0;
    }

    if (outerFrame) {
      for (const inst of instances) outerFrame.appendChild(inst);
    } else {
      for (const inst of instances) figma.currentPage.appendChild(inst);
    }

    cursorX += instances.length * (iW + colGap) + outerGap;
  }

  if (outerFrame) {
    const firstCombo = groups[groupKeys[0]] && groups[groupKeys[0]][0];
    const frameH = firstCombo ? firstCombo.component.height : 100;
    outerFrame.resize(Math.max(1, cursorX - outerGap), frameH);
    outerFrame.x = center.x - outerFrame.width / 2;
    outerFrame.y = center.y - outerFrame.height / 2;
    figma.currentPage.selection = [outerFrame];
    figma.viewport.scrollAndZoomIntoView([outerFrame]);
  }

  figma.ui.postMessage({ type: "done", count: totalInstances });
}

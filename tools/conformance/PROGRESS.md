# faijs-freecad conformance 进度表

- 生成时间: 2026-12-20T11:53:16.017Z
- 对应用例集: `C:\my\Faicad\faijs\packages\tests\conformance`（faijs 0.51.2 conformance suite）
- 管线: faijs-freecad `src/to-fcstd`（analyzeFaijs → rehearse → planFcstd → convertFaijsToFcstd）
- 口径: **通过** = 转换成功产出 FCStd；**失败** = 任一阶段抛错；**暂时 gap** = 显式 `FcGapError`（plan 未登记 callee）。gap 只是暂时状态，必须解决，不能当作合法终态。
- 另注: 通过但账本含 `computed`（Part::Feature 载体 + Shape 缓存，非原生参数化对象）降级的 ops 共 16 个，单列在「降级待升级」一节——同样需要逐步升级为原生/组合对象。

## 总览

| 集合 | 总数 | 已通过 | 失败 | 暂时 gap |
| --- | --- | --- | --- | --- |
| ops (204 API 最小案例) | 204 | 63 | 0 | 141 |
| syntax (语法特性正/负向) | 85 | 45 | 16 | 24 |
| 合计 | 289 | 108 | 16 | 165 |

## ops 失败（0）

无。

## ops 暂时 gap（141，必须解决）

| 用例 | FcGapError（callee:reason） |
| --- | --- |
| ops/sketchOnPlane | sketchOnPlane:unresolved-ref:loop[0].contours |
| ops/sketchOnFace | sketchOnFace:unresolved-ref:loop[0].contours |
| ops/sketchOnSurface | sketchOnSurface:unresolved-ref:loop[0].contours |
| ops/punchHole | punchHole:unresolved-ref:loop[0].contours |
| ops/wire | length:unknown-op:length |
| ops/wireFromEdges | length:unknown-op:length |
| ops/helix | length:unknown-op:length |
| ops/validateSolid | validateSolid:unknown-op:validateSolid |
| ops/checkShape | checkShape:unknown-op:checkShape |
| ops/evolution | evolution:unknown-op:evolution |
| ops/history | history:unknown-op:history |
| ops/lineage | lineage:unknown-op:lineage |
| ops/profileFromRings | profileFromRings:unresolved-ref:sec |
| ops/sectionsToJson | sectionsToJson:unresolved-ref:sec |
| ops/bandProfiles | bandProfiles:unknown-op:bandProfiles |
| ops/sliceBandProfiles | bandProfiles:unknown-op:bandProfiles; sliceBandProfiles:unresolved-ref:bp |
| ops/formatBandProfilesSummary | bandProfiles:unknown-op:bandProfiles; formatBandProfilesSummary:unresolved-ref:bp |
| ops/rotate_euler | bounds3D:unknown-op:bounds3D |
| ops/filletVariable | edgeRef:unknown-op:edgeRef; filletVariable:unresolved-ref:e |
| ops/splitByPlane | splitByPlane:unmapped-op:splitByPlane |
| ops/sectionByPlane | length:unknown-op:length |
| ops/removeHolesFromFace | removeHolesFromFace:unmapped-op:removeHolesFromFace |
| ops/sweep | wire:wire-nonzero-z-unsupported; sweep:unresolved-ref:spine |
| ops/sweepRaw | wire:wire-nonzero-z-unsupported |
| ops/loft | translate:unresolved-expr:cad.beginSketch('XY').circle(3).build(); loft:unresolved-ref:c2[1] |
| ops/loftAdvanced | translate:unresolved-expr:cad.beginSketch('XY').circle(3).build() |
| ops/offset2d | length:unknown-op:length |
| ops/halfSpace | halfSpace:unmapped-op:halfSpace; cut:unresolved-ref:half |
| ops/exportStl | exportStl:unknown-op:exportStl; exportStl:unknown-op:exportStl |
| ops/exportBrep | exportBrep:unknown-op:exportBrep |
| ops/exportStep | exportStep:unknown-op:exportStep |
| ops/exportStepInfo | exportStepInfo:unknown-op:exportStepInfo |
| ops/export3mf | export3mf:unknown-op:export3mf |
| ops/isEdge | isEdge:unknown-op:isEdge |
| ops/isFace | isFace:unknown-op:isFace |
| ops/isShell | isShell:unknown-op:isShell |
| ops/isVertex | iterShapes:unknown-op:iterShapes; isVertex:unresolved-expr:subs[0] |
| ops/isWire | isWire:unknown-op:isWire |
| ops/isCompound | isCompound:unknown-op:isCompound |
| ops/isCompSolid | isCompSolid:unknown-op:isCompSolid |
| ops/isEqual | isEqual:unknown-op:isEqual |
| ops/toSVG | toSVG:unknown-op:toSVG |
| ops/toMultiviewSVG | toMultiviewSVG:unknown-op:toMultiviewSVG |
| ops/toPNG | toPNG:unknown-op:toPNG |
| ops/toMultiviewPNG | toMultiviewPNG:unknown-op:toMultiviewPNG |
| ops/edge | length:unknown-op:length |
| ops/circleArc | length:unknown-op:length |
| ops/ellipseEdge | length:unknown-op:length |
| ops/ellipseArc | length:unknown-op:length |
| ops/tangentArc | length:unknown-op:length |
| ops/approximatePoints | approximatePoints:unmapped-op:approximatePoints; length:unresolved-ref:c |
| ops/interpolateWithTangents | interpolateWithTangents:unmapped-op:interpolateWithTangents; length:unresolved-ref:c |
| ops/curveDegreeElevate | approximatePoints:unmapped-op:approximatePoints; curveDegreeElevate:unresolved-ref:c; length:unresolved-ref:up |
| ops/curveKnotInsert | approximatePoints:unmapped-op:approximatePoints; curveKnotInsert:unresolved-ref:c; length:unresolved-ref:refined |
| ops/curveKnotRemove | approximatePoints:unmapped-op:approximatePoints; curveKnotInsert:unresolved-ref:c; curveKnotRemove:unresolved-ref:c2; length:unresolved-ref:lean |
| ops/curveIsPeriodic | curveIsPeriodic:unknown-op:curveIsPeriodic |
| ops/faceOnSurface | outerWire:unknown-op:outerWire; faceOnSurface:unresolved-ref:boundary |
| ops/nonPlanarFace | wire:wire-nonzero-z-unsupported; nonPlanarFace:unresolved-ref:w |
| ops/makeSolid | makeSolid:unknown-op:makeSolid |
| ops/reverseSurfaceU | reverseSurfaceU:unknown-op:reverseSurfaceU |
| ops/outerWire | outerWire:unknown-op:outerWire; length:unresolved-ref:ow |
| ops/containsPoint | containsPoint:unknown-op:containsPoint |
| ops/isInside | isInside:unknown-op:isInside |
| ops/distanceBetween | distanceBetween:unknown-op:distanceBetween |
| ops/inertia | inertia:unknown-op:inertia |
| ops/linearCenterOfMass | linearCenterOfMass:unknown-op:linearCenterOfMass |
| ops/volumeCenterOfMass | volumeCenterOfMass:unknown-op:volumeCenterOfMass |
| ops/shapeInfo | shapeInfo:unknown-op:shapeInfo |
| ops/faceDetails | faceDetails:unknown-op:faceDetails |
| ops/edgeDetails | edgeDetails:unknown-op:edgeDetails |
| ops/projectPointOnEdge | projectPointOnEdge:unknown-op:projectPointOnEdge |
| ops/projectPointOnFace | projectPointOnFace:unknown-op:projectPointOnFace |
| ops/classifyPointOnFace | classifyPointOnFace:unknown-op:classifyPointOnFace |
| ops/uvFromPoint | uvFromPoint:unknown-op:uvFromPoint |
| ops/vertexPosition | iterShapes:unknown-op:iterShapes; vertexPosition:unresolved-expr:subs[0] |
| ops/subShapeCount | subShapeCount:unknown-op:subShapeCount |
| ops/iterShapes | iterShapes:unknown-op:iterShapes |
| ops/liftCurve2d | liftCurve2d:unknown-op:liftCurve2d; length:unresolved-ref:w |
| ops/commonCells | commonCells:unknown-op:commonCells |
| ops/edgeRef | edgeRef:unknown-op:edgeRef |
| ops/faceRef | faceRef:unknown-op:faceRef |
| ops/jointTrajectory | jointTrajectory:unresolved-ref:joints.joints |
| ops/inverseKinematics | inverseKinematics:unresolved-ref:joints.joints |
| ops/mechanismDOF | mechanismDOF:unresolved-ref:joints.joints |
| ops/asset | asset:unknown-op:asset |
| ops/import_step | faijs execution failed at import_step (line 1): [faijs/op] import_step: E_OP_FAILED: asset file resolution unsupported in converter: packages/tests/conformance/assets/box_boss.step |
| ops/importStep | faijs execution failed at importStep (line 1): [faijs/op] import_step: E_OP_FAILED: asset file resolution unsupported in converter: packages/tests/conformance/assets/box_boss.step |
| ops/fromMesh | [parser] line 1: [security] SEC_FREE_IDENT line 1: unknown identifier "cad_mesh" (not declared, not a known namespace) |
| ops/compound | bounds3D:unknown-op:bounds3D |
| ops/place | place:unresolved-expr:Math.sin(Math.PI / 4)[2].rotation |
| ops/sketch | sketch:unmapped-op:sketch |
| ops/fai_extrude | fai_extrude:unmapped-op:fai_extrude |
| ops/fai_split | fai_split:unmapped-op:fai_split |
| ops/group | group:expected-single-output:0 |
| ops/load | load:unknown-op:load |
| ops/text | text:unmapped-op:text |
| ops/cut | cut:unknown-op:cut |
| ops/fuse | fuse:unknown-op:fuse |
| ops/gridPattern | gridPattern:unknown-op:gridPattern |
| ops/rectangularPattern | rectangularPattern:unknown-op:rectangularPattern |
| ops/setBooleanOperandValidation | setBooleanOperandValidation:unknown-op:setBooleanOperandValidation |
| ops/pmiItems | addDatum:receiver-method-unmapped:addDatum; pmiItems:unknown-op:pmiItems |
| ops/pmiOn | faceBySelector:unknown-op:faceBySelector; addDatum:receiver-method-unmapped:addDatum; pmiOn:unresolved-ref:ref |
| ops/pmiDatums | addDatum:receiver-method-unmapped:addDatum; pmiDatums:unknown-op:pmiDatums |
| ops/pmiThreads | pmiThreads:unknown-op:pmiThreads |
| ops/pmiGeneralNotes | addGeneralNote:receiver-method-unmapped:addGeneralNote; pmiGeneralNotes:unknown-op:pmiGeneralNotes |
| ops/pmiGeneralSurfaceTextures | addGeneralSurfaceTexture:receiver-method-unmapped:addGeneralSurfaceTexture; pmiGeneralSurfaceTextures:unknown-op:pmiGeneralSurfaceTextures |
| ops/pmiLocalSurfaceTextures | addLocalSurfaceTexture:receiver-method-unmapped:addLocalSurfaceTexture; pmiLocalSurfaceTextures:unknown-op:pmiLocalSurfaceTextures |
| ops/formatThreadHole | pmiThreads:unknown-op:pmiThreads; formatThreadHole:unresolved-expr:taps[0] |
| ops/formatGeneralNote | addGeneralNote:receiver-method-unmapped:addGeneralNote; formatGeneralNote:unresolved-expr:cad.pmiGeneralNotes(part0)[0] |
| ops/faceBySelector | faceBySelector:unknown-op:faceBySelector; addDatum:receiver-method-unmapped:addDatum |
| ops/faceFrame | faceFrame:unknown-op:faceFrame; beginSketch:unresolved-ref:frame; circle:receiver-method-unmapped:circle; extrude:receiver-method-unmapped:extrude |
| ops/planeFrame | planeFrame:unknown-op:planeFrame; beginSketch:unresolved-ref:f; rect:receiver-method-unmapped:rect; build:receiver-method-unmapped:build |
| ops/inspectMassProps | inspectMassProps:unknown-op:inspectMassProps |
| ops/length | length:unknown-op:length |
| ops/bounds3D | bounds3D:unknown-op:bounds3D |
| ops/faceCount | faceCount:unknown-op:faceCount |
| ops/edgeCount | edgeCount:unknown-op:edgeCount |
| ops/vertexCount | vertexCount:unknown-op:vertexCount |
| ops/shapeType | shapeType:unknown-op:shapeType |
| ops/viewCamera | viewCamera:unknown-op:viewCamera |
| ops/projectView | projectView:unknown-op:projectView |
| ops/projectSheet | projectSheet:unknown-op:projectSheet |
| ops/complexExtrude | complexExtrude:unknown-op:complexExtrude |
| ops/twistExtrude | twistExtrude:unknown-op:twistExtrude |
| ops/roof | roof:unknown-op:roof |
| ops/boss | boss:unknown-op:boss |
| ops/thread | thread:unknown-op:thread |
| ops/convexHull | convexHull:unknown-op:convexHull |
| ops/makeBaseBox | makeBaseBox:unknown-op:makeBaseBox |
| ops/ellipsoid | ellipsoid:unknown-op:ellipsoid |
| ops/rotate | rotate:unmapped-op:rotate; bounds3D:unresolved-ref:q |
| ops/locate | locate:unknown-op:locate |
| ops/offset | offset:unknown-op:offset |
| ops/heal | heal:unknown-op:heal |
| ops/simplify | simplify:unknown-op:simplify |
| ops/isSameShape | isSameShape:unknown-op:isSameShape |
| ops/autoHeal | autoHeal:unknown-op:autoHeal |
| ops/fixShape | fixShape:unknown-op:fixShape |
| ops/healSolid | healSolid:unknown-op:healSolid |
| ops/fixSelfIntersection | fixSelfIntersection:unknown-op:fixSelfIntersection; length:unresolved-ref:q |

## ops 已通过（63）

| API | 结果 | 账本 disposition 分布 | 备注 |
| --- | --- | --- | --- |
| box | 通过 | {"native":1,"non-modeling":1} |  |
| sphere | 通过 | {"native":1,"non-modeling":1} |  |
| cylinder | 通过 | {"native":1,"non-modeling":1} |  |
| cone | 通过 | {"native":1,"non-modeling":1} |  |
| wedge | 通过 | {"composed":1,"non-modeling":1} |  |
| screw | 通过 | {"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| profile | 通过 | {"native":1,"non-modeling":1} |  |
| faceFromWire | 通过 | {"native":1,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| setUnits | 通过 | {"native":1,"non-modeling":1} |  |
| sections | 通过 | {"native":1,"non-modeling":1} |  |
| compareSections | 通过 | {"native":1,"non-modeling":1} |  |
| translate | 通过 | {"native":2,"non-modeling":1} |  |
| scale | 通过 | {"native":2,"non-modeling":1} |  |
| scale3d | 通过 | {"native":2,"non-modeling":1} |  |
| chamfer | 通过 | {"native":2,"non-modeling":1} |  |
| fillet | 通过 | {"native":2,"non-modeling":1} |  |
| shell | 通过 | {"native":2,"non-modeling":1} |  |
| draft | 通过 | {"native":1,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| thicken | 通过 | {"native":2,"non-modeling":1} |  |
| defeature | 通过 | {"native":1,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| reverseShape | 通过 | {"native":1,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| unifySameDomain | 通过 | {"native":1,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| sew | 通过 | {"computed":3,"non-modeling":1} | 降级：computed，待升级 |
| sewAndSolidify | 通过 | {"computed":7,"non-modeling":1} | 降级：computed，待升级 |
| union | 通过 | {"native":3,"non-modeling":1} |  |
| subtract | 通过 | {"native":3,"non-modeling":1} |  |
| intersect | 通过 | {"native":3,"non-modeling":1} |  |
| extrude | 通过 | {"native":2,"non-modeling":1} |  |
| revolve | 通过 | {"native":2,"non-modeling":1} |  |
| surface | 通过 | {"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| solidFromFaces | 通过 | {"computed":7,"non-modeling":1} | 降级：computed，待升级 |
| draftPrism | 通过 | {"native":1,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| boolean | 通过 | {"native":3,"non-modeling":1} |  |
| alignTo | 通过 | {"native":2,"non-modeling":1} |  |
| faceNormal | 通过 | {"native":1,"non-modeling":1} |  |
| bboxCenter | 通过 | {"native":1,"non-modeling":1} |  |
| bboxMin | 通过 | {"native":1,"non-modeling":1} |  |
| bboxMax | 通过 | {"native":1,"non-modeling":1} |  |
| import_brep | 通过 | {"imported":1,"non-modeling":1} |  |
| createSketch | 通过 | {"native":1,"non-modeling":1} |  |
| beginSketch | 通过 | {"datum":2,"composed":1,"non-modeling":1} |  |
| fai_drill | 通过 | {"native":1,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| fai_drill_tapper | 通过 | {"native":1,"composed":1,"non-modeling":1} |  |
| assembly | 通过 | {"native":2,"composed":1,"non-modeling":1} |  |
| copy | 通过 | {"native":1,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| svgExtrude | 通过 | {"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| dxfExtrude | 通过 | {"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| split | 通过 | {"native":2,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| linearPattern | 通过 | {"native":1,"composed":1,"non-modeling":1} |  |
| circularPattern | 通过 | {"native":1,"composed":1,"non-modeling":1} |  |
| pattern | 通过 | {"native":1,"composed":1,"non-modeling":1} |  |
| mirrorJoin | 通过 | {"native":1,"composed":1,"non-modeling":1} |  |
| mirror | 通过 | {"native":2,"non-modeling":1} |  |
| clone | 通过 | {"native":1,"composed":1,"non-modeling":1} |  |
| torus | 通过 | {"native":1,"non-modeling":1} |  |
| area | 通过 | {"native":1,"non-modeling":1} |  |
| volume | 通过 | {"native":1,"non-modeling":1} |  |
| centerOfMass | 通过 | {"native":1,"non-modeling":1} |  |
| isSolid | 通过 | {"native":1,"non-modeling":1} |  |
| drill | 通过 | {"native":1,"composed":1,"non-modeling":1} |  |
| pocket | 通过 | {"native":2,"composed":1,"non-modeling":1} |  |
| applyMatrix | 通过 | {"native":2,"non-modeling":1} |  |
| isValid | 通过 | {"native":1,"non-modeling":1} |  |

## 降级待升级（computed，16）

| API | dispositions |
| --- | --- |
| screw | {"computed":1,"non-modeling":1} |
| faceFromWire | {"native":1,"computed":1,"non-modeling":1} |
| draft | {"native":1,"computed":1,"non-modeling":1} |
| defeature | {"native":1,"computed":1,"non-modeling":1} |
| reverseShape | {"native":1,"computed":1,"non-modeling":1} |
| unifySameDomain | {"native":1,"computed":1,"non-modeling":1} |
| sew | {"computed":3,"non-modeling":1} |
| sewAndSolidify | {"computed":7,"non-modeling":1} |
| surface | {"computed":1,"non-modeling":1} |
| solidFromFaces | {"computed":7,"non-modeling":1} |
| draftPrism | {"native":1,"computed":1,"non-modeling":1} |
| fai_drill | {"native":1,"computed":1,"non-modeling":1} |
| copy | {"native":1,"computed":1,"non-modeling":1} |
| svgExtrude | {"computed":1,"non-modeling":1} |
| dxfExtrude | {"computed":1,"non-modeling":1} |
| split | {"native":2,"computed":1,"non-modeling":1} |

## syntax 失败（16）

| 用例 | 特性 | 期望 | 诊断 |
| --- | --- | --- | --- |
| syntax/neg-alias-conflict | conflicting pattern mode aliases rejected | 拒绝 E_ARGS_CONFLICT | expected E_ARGS_CONFLICT but got E_PATTERN_MODE — faijs execution failed at pattern (line 2): [faijs/op] pattern: E_PATTERN_MODE: E_PATTERN_MODE: pattern mode alias conflict: linear vs circular — use one of mode/kind/type only |
| syntax/neg-break-stmt | break rejected | 拒绝 E_CONTROL_FLOW | expected E_CONTROL_FLOW but got E_SYNTAX — [parser] line 1: SyntaxError: Unsyntactic break |
| syntax/neg-call-local-fn-in-body | calling a local function inside a function body rejected | 拒绝 E_STATEMENT | expected rejection (E_STATEMENT) but script was converted |
| syntax/neg-continue-stmt | continue rejected | 拒绝 E_CONTROL_FLOW | expected E_CONTROL_FLOW but got E_SYNTAX — [parser] line 1: SyntaxError: Unsyntactic continue |
| syntax/neg-duplicate-function-name | duplicate function names rejected | 拒绝 E_STATEMENT | expected rejection (E_STATEMENT) but script was converted |
| syntax/neg-dynamic-import | dynamic import() rejected | 拒绝 E_IMPORT | expected E_IMPORT but got E_SECURITY\|SEC_SYNTAX — [parser] line 1: [security] dangerous syntax: ImportExpression |
| syntax/neg-eval-call | eval rejected | 拒绝 E_SYNTAX | expected E_SYNTAX but got E_SECURITY\|SEC_IDENT — [parser] line 1: [security] SEC_IDENT line 1: "eval" is not allowed |
| syntax/neg-import-in-function | import inside function body rejected | 拒绝 E_IMPORT | expected E_IMPORT but got E_SYNTAX — [parser] line 2: SyntaxError: 'import' and 'export' may only appear at the top level (2:2) |
| syntax/neg-import-unregistered-module | import of an unregistered namespace rejected | 拒绝 (任意诊断) | expected rejection (any diagnostic) but script was converted |
| syntax/neg-new-expr | new expression rejected | 拒绝 E_SYNTAX | expected rejection (E_SYNTAX) but script was converted |
| syntax/neg-new-function | new Function rejected | 拒绝 E_SYNTAX | expected E_SYNTAX but got E_SECURITY\|SEC_IDENT — [parser] line 1: [security] SEC_IDENT line 1: "Function" is not allowed |
| syntax/neg-unknown-arg-key-box | undeclared option key on cad.box rejected | 拒绝 E_ARGS_UNKNOWN_KEY | expected rejection (E_ARGS_UNKNOWN_KEY) but script was converted |
| syntax/neg-unknown-arg-key-pattern | undeclared option key on linear pattern rejected | 拒绝 E_ARGS_UNKNOWN_KEY | expected rejection (E_ARGS_UNKNOWN_KEY) but script was converted |
| syntax/neg-unknown-local-fn | unknown local function name rejected | 拒绝 E_REFERENCE | expected E_REFERENCE but got E_SECURITY\|SEC_FREE_IDENT — [parser] line 1: [security] SEC_FREE_IDENT line 1: unknown identifier "noSuchFn" (not declared, not a known namespace) |
| syntax/pos-let-reassign-op | let declaration + reassignment via cad op | 接受并执行 | Cannot read properties of undefined (reading 'replace') |
| syntax/pos-spread-array-literal-args | spread of array literal in positional args folds | 接受并执行 | [parser] line 1: cannot statically evaluate spread in arguments (must reference an array param or literal) |

## syntax 暂时 gap（24，必须解决）

| 用例 | 特性 | 诊断 |
| --- | --- | --- |
| syntax/pos-array-index-read | array literal with index access in args | box:unresolved-expr:dims[0] |
| syntax/pos-assigned-member-call | assigned member method call on shape | fillet:receiver-method-unmapped:fillet |
| syntax/pos-builtin-degree-converter | DEGREE built-in converts degrees to radians | length:unknown-op:length |
| syntax/pos-chained-shape-method | chained shape method: cad.box().fillet() | fillet:receiver-method-unmapped:fillet |
| syntax/pos-const-destructure-op | const { k } = cad.op() destructuring | fai_split:unmapped-op:fai_split |
| syntax/pos-data-arrow-in-args | pure data arrow inside comprehension expression | box:unresolved-ref:n |
| syntax/pos-function-def-call | top-level function definition called from top level | makeBox:unknown-op:makeBox |
| syntax/pos-function-destructure-return | destructuring const from local function return object | mk:unknown-op:mk |
| syntax/pos-function-if-else-body | if/else inside function body | pick:unknown-op:pick |
| syntax/pos-function-local-let-const-var | local let/const/var inside function body | mk:unknown-op:mk |
| syntax/pos-function-multi-positional | local function with several positional parameters | mk:unknown-op:mk |
| syntax/pos-function-nested-def | nested function definition inside function body | outer:unknown-op:outer |
| syntax/pos-function-options-by-name | local fn call: trailing object keys bind remaining params by name | mk:unknown-op:mk |
| syntax/pos-function-reassign-call | re-assignment with local function call | mk:unknown-op:mk |
| syntax/pos-function-return-array | local function returning an array | mk:unknown-op:mk |
| syntax/pos-function-side-effect-call | bare side-effect call to local function | mk:unknown-op:mk |
| syntax/pos-global-math | JS global Math usable in args | box:unresolved-ref:r |
| syntax/pos-global-number-string-boolean | JS globals Number / String / Boolean | box:unresolved-ref:n |
| syntax/pos-global-object-array | JS globals Object / Array | box:unresolved-expr:arr.length * 5 |
| syntax/pos-global-parseint | JS global parseInt | box:unresolved-ref:n |
| syntax/pos-import-registered-namespace | top-level import of a registered namespace | requires registered-lib: faijs-freecad rehearsal runtime has no custom-lib registration |
| syntax/pos-runtime-expression-member | member-access chain on statement variable at runtime | box:unresolved-ref:m |
| syntax/pos-runtime-expression-var | statement-variable expression kept as ExprIR (ternary) | box:unresolved-ref:w |
| syntax/pos-ternary-fold | ternary over literals folds | box:unresolved-ref:big |

## syntax 已通过（45）

| 用例 | 类型 | 特性 | 契约出处 | 备注 |
| --- | --- | --- | --- | --- |
| syntax/neg-alias-unknown-value | 负向 | unknown pattern mode value rejected | docs/language-design.md §2.5 (unknown value is an error naming the legal set) | E_PATTERN_MODE |
| syntax/neg-class-declaration | 负向 | class declaration rejected (security red line) | docs/language-design.md §2.3 | E_STATEMENT |
| syntax/neg-const-reassign | 负向 | re-assignment must be a cad.op() call | docs/language-design.md §2.3 | E_STATEMENT |
| syntax/neg-do-while | 负向 | do-while loop rejected | docs/language-design.md §2.1 forbidden (E_CONTROL_FLOW) | E_CONTROL_FLOW |
| syntax/neg-export-declaration | 负向 | export declaration rejected | docs/language-design.md §2.1 forbidden (E_SYNTAX) | E_SYNTAX |
| syntax/neg-export-default-non-fn | 负向 | export default non-function rejected | docs/language-design.md §2.1 forbidden (E_SYNTAX) | E_SYNTAX |
| syntax/neg-for-in | 负向 | for-in loop rejected | docs/language-design.md §2.1 forbidden (E_CONTROL_FLOW) | E_CONTROL_FLOW |
| syntax/neg-for-loop | 负向 | for loop rejected | docs/language-design.md §2.1 forbidden (E_CONTROL_FLOW) | E_CONTROL_FLOW |
| syntax/neg-for-of | 负向 | for-of loop rejected | docs/language-design.md §2.1 forbidden (E_CONTROL_FLOW) | E_CONTROL_FLOW |
| syntax/neg-free-ident | 负向 | undeclared identifier outside safe globals rejected | docs/language-design.md §2.7 (SEC_FREE_IDENT) | E_SECURITY\|SEC_FREE_IDENT |
| syntax/neg-function-destructure-params | 负向 | destructured function params rejected (plain identifiers only) | docs/language-design.md §2.3 | E_STATEMENT |
| syntax/neg-import-non-contiguous | 负向 | non-contiguous top-level imports rejected | docs/language-design.md §2.1 forbidden (E_IMPORT) | E_IMPORT |
| syntax/neg-labeled-stmt | 负向 | labeled statement rejected | docs/language-design.md §2.1 forbidden (E_CONTROL_FLOW) | E_CONTROL_FLOW |
| syntax/neg-reserved-assign | 负向 | assignment to reserved unit name rejected | docs/language-design.md §2.7 (SEC_RESERVED_ASSIGN) | E_SECURITY\|SEC_RESERVED_ASSIGN |
| syntax/neg-reserved-declare | 负向 | declaration shadowing reserved unit name rejected | docs/language-design.md §2.7 (SEC_RESERVED_ASSIGN) | E_SECURITY\|SEC_RESERVED_ASSIGN |
| syntax/neg-switch | 负向 | switch statement rejected | docs/language-design.md §2.1 forbidden (E_CONTROL_FLOW) | E_CONTROL_FLOW |
| syntax/neg-throw | 负向 | throw statement rejected | docs/language-design.md §2.1 forbidden (E_CONTROL_FLOW) | E_CONTROL_FLOW |
| syntax/neg-try-catch | 负向 | try/catch rejected | docs/language-design.md §2.1 forbidden (E_CONTROL_FLOW) | E_CONTROL_FLOW |
| syntax/neg-try-finally | 负向 | try/finally rejected | docs/language-design.md §2.1 forbidden (E_CONTROL_FLOW) | E_CONTROL_FLOW |
| syntax/neg-while | 负向 | while loop rejected | docs/language-design.md §2.1 forbidden (E_CONTROL_FLOW) | E_CONTROL_FLOW |
| syntax/neg-with-statement | 负向 | with statement rejected | docs/language-design.md §2.3 | E_SYNTAX |
| syntax/pos-alias-pattern-kind | 正向 | pattern alias kind accepted | docs/language-design.md §2.5 |  |
| syntax/pos-alias-pattern-type | 正向 | pattern alias type accepted | docs/language-design.md §2.5 |  |
| syntax/pos-arg-fold-expr | 正向 | foldable binary expressions in positional args | docs/language-design.md §2.1 / §2.5 |  |
| syntax/pos-await-in-export-default | 正向 | await inside export default async container | docs/language-design.md §2.1 / §2.2 |  |
| syntax/pos-await-stripped | 正向 | optional await on statement call is stripped | docs/language-design.md §2.1 |  |
| syntax/pos-chained-sketch-builder | 正向 | chained sketch builder: beginSketch().rect().extrude() | docs/language-design.md §2.3 |  |
| syntax/pos-comments | 正向 | line and block comments | docs/language-design.md §2.2 / §2.3 |  |
| syntax/pos-container-api-version-header | 正向 | // apiVersion: 1 header | docs/language-design.md §2.2 |  |
| syntax/pos-container-export-default | 正向 | export default async (cad) => { … } container | docs/language-design.md §2.2 |  |
| syntax/pos-global-date-now | 正向 | JS global Date (Date.now) | docs/language-design.md §2.7 |  |
| syntax/pos-global-json | 正向 | JS global JSON | docs/language-design.md §2.7 |  |
| syntax/pos-if-in-export-default | 正向 | if/else block inside export default container | docs/language-design.md §2.1 |  |
| syntax/pos-logical-unary-expr | 正向 | logical and unary expressions in if condition / args | docs/language-design.md §2.1 / §2.4 |  |
| syntax/pos-negative-literal-expr | 正向 | unary minus fold on literals | docs/language-design.md §2.4 |  |
| syntax/pos-nested-call-arg | 正向 | nested namespace call as argument (query ref) | docs/language-design.md §2.4 / §2.5 |  |
| syntax/pos-param-const-fold | 正向 | const parameter folded from literal expression | docs/language-design.md §2.3 / §2.4 |  |
| syntax/pos-shadow-js-global | 正向 | script declaration may shadow a JS global | docs/language-design.md §2.7 |  |
| syntax/pos-template-literal-fold | 正向 | template literal folds | docs/language-design.md §2.4 |  |
| syntax/pos-top-level-if-else | 正向 | top-level if/else block (condition node) | docs/language-design.md §2.1 / §2.3 |  |
| syntax/pos-top-level-if-no-else | 正向 | top-level if without else | docs/language-design.md §2.1 |  |
| syntax/pos-top-return-array | 正向 | top-level return [ { shape } ] | docs/language-design.md §2.1 / §2.3 |  |
| syntax/pos-top-return-object | 正向 | top-level return { shape: … } | docs/language-design.md §2.1 / §2.3 |  |
| syntax/pos-unicode-identifier | 正向 | hand-written code may use any legal JS identifier | docs/language-design.md §2.6 |  |
| syntax/pos-unit-constants-fold | 正向 | built-in unit constants MM / CM / INCH fold statically | docs/language-design.md §2.7 |  |

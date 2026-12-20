# faijs-freecad conformance 进度表

- 生成时间: 2026-12-20T16:55:15.649Z
- 对应用例集: `faijs/packages/tests/conformance`（faijs 0.51.2 conformance suite，faijs commit `0de98e9dc1eeba7590f5bf2bb0d58c44a71fa802`）
- 管线: faijs-freecad `src/to-fcstd`（analyzeFaijs → rehearse → planFcstd → convertFaijsToFcstd）
- 口径: **通过** = 转换成功产出 FCStd；**失败** = 任一阶段抛错；**暂时 gap** = 显式 `FcGapError`（plan 未登记 callee）。gap 只是暂时状态，必须解决，不能当作合法终态。
- 另注: 通过但账本含 `computed`（Part::Feature 载体 + Shape 缓存，非原生参数化对象）降级的 ops 共 74 个，单列在「降级待升级」一节——同样需要逐步升级为原生/组合对象。

## 总览

| 集合 | 总数 | 已通过 | 失败 | 暂时 gap |
| --- | --- | --- | --- | --- |
| ops (204 API 最小案例) | 204 | 203 | 1 | 0 |
| syntax (语法特性正/负向) | 85 | 70 | 15 | 0 |
| 合计 | 289 | 273 | 16 | 0 |

## ops 失败（1）

| 用例 | 诊断 |
| --- | --- |
| ops/wedge | faijs execution failed at wedge (line 1): [faijs/op] wedge: E_OP_FAILED: [api] wedge.angle must be a finite number, got undefined |

## ops 暂时 gap（0，必须解决）

无。

## ops 已通过（203）

| API | 结果 | 账本 disposition 分布 | 备注 |
| --- | --- | --- | --- |
| box | 通过 | {"native":1,"non-modeling":1} |  |
| sphere | 通过 | {"native":1,"non-modeling":1} |  |
| cylinder | 通过 | {"native":1,"non-modeling":1} |  |
| cone | 通过 | {"native":1,"non-modeling":1} |  |
| screw | 通过 | {"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| profile | 通过 | {"native":1,"non-modeling":1} |  |
| sketchOnPlane | 通过 | {"native":1,"non-modeling":1} |  |
| sketchOnFace | 通过 | {"native":1,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| sketchOnSurface | 通过 | {"native":1,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| punchHole | 通过 | {"native":1,"composed":1,"non-modeling":1} |  |
| wire | 通过 | {"native":1,"non-modeling":1} |  |
| wireFromEdges | 通过 | {"computed":3,"non-modeling":1} | 降级：computed，待升级 |
| faceFromWire | 通过 | {"native":1,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| helix | 通过 | {"native":1,"non-modeling":1} |  |
| validateSolid | 通过 | {"native":1,"non-modeling":1} |  |
| checkShape | 通过 | {"native":1,"non-modeling":1} |  |
| evolution | 通过 | {"native":2,"non-modeling":1} |  |
| history | 通过 | {"native":2,"non-modeling":1} |  |
| lineage | 通过 | {"native":2,"non-modeling":1} |  |
| setUnits | 通过 | {"native":1,"non-modeling":1} |  |
| sections | 通过 | {"native":1,"non-modeling":1} |  |
| profileFromRings | 通过 | {"native":1,"non-modeling":2} |  |
| sectionsToJson | 通过 | {"native":1,"non-modeling":2} |  |
| compareSections | 通过 | {"native":1,"non-modeling":3} |  |
| bandProfiles | 通过 | {"native":1,"non-modeling":1} |  |
| sliceBandProfiles | 通过 | {"native":1,"non-modeling":2} |  |
| formatBandProfilesSummary | 通过 | {"native":1,"non-modeling":2} |  |
| translate | 通过 | {"native":2,"non-modeling":1} |  |
| rotate_euler | 通过 | {"native":2,"non-modeling":1} |  |
| scale | 通过 | {"native":2,"non-modeling":1} |  |
| scale3d | 通过 | {"native":2,"non-modeling":1} |  |
| chamfer | 通过 | {"native":2,"non-modeling":1} |  |
| fillet | 通过 | {"native":2,"non-modeling":1} |  |
| shell | 通过 | {"native":2,"non-modeling":1} |  |
| draft | 通过 | {"native":1,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| thicken | 通过 | {"native":2,"non-modeling":1} |  |
| filletVariable | 通过 | {"native":2,"non-modeling":2} |  |
| splitByPlane | 通过 | {"native":1,"computed":1,"non-modeling":2} | 降级：computed，待升级 |
| sectionByPlane | 通过 | {"native":1,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| defeature | 通过 | {"native":1,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| reverseShape | 通过 | {"native":1,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| unifySameDomain | 通过 | {"native":1,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| sew | 通过 | {"native":1,"computed":4,"non-modeling":1} | 降级：computed，待升级 |
| sewAndSolidify | 通过 | {"native":1,"computed":12,"non-modeling":1} | 降级：computed，待升级 |
| removeHolesFromFace | 通过 | {"native":2,"computed":2,"non-modeling":1} | 降级：computed，待升级 |
| union | 通过 | {"native":3,"non-modeling":1} |  |
| subtract | 通过 | {"native":3,"non-modeling":1} |  |
| intersect | 通过 | {"native":3,"non-modeling":1} |  |
| extrude | 通过 | {"native":2,"non-modeling":1} |  |
| revolve | 通过 | {"native":2,"non-modeling":1} |  |
| sweep | 通过 | {"datum":2,"native":1,"computed":2,"non-modeling":1} | 降级：computed，待升级 |
| sweepRaw | 通过 | {"datum":2,"native":1,"computed":2,"non-modeling":1} | 降级：computed，待升级 |
| loft | 通过 | {"datum":4,"native":4,"non-modeling":1} |  |
| loftAdvanced | 通过 | {"datum":4,"native":3,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| surface | 通过 | {"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| offset2d | 通过 | {"native":2,"non-modeling":1} |  |
| solidFromFaces | 通过 | {"native":1,"computed":12,"non-modeling":1} | 降级：computed，待升级 |
| halfSpace | 通过 | {"native":2,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| exportStl | 通过 | {"native":1,"non-modeling":2} |  |
| exportBrep | 通过 | {"native":1,"non-modeling":1} |  |
| exportStep | 通过 | {"native":1,"non-modeling":1} |  |
| exportStepInfo | 通过 | {"native":1,"non-modeling":1} |  |
| export3mf | 通过 | {"native":1,"non-modeling":1} |  |
| isEdge | 通过 | {"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| isFace | 通过 | {"native":1,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| isShell | 通过 | {"native":1,"computed":4,"non-modeling":1} | 降级：computed，待升级 |
| isVertex | 通过 | {"computed":1,"non-modeling":2} | 降级：computed，待升级 |
| isWire | 通过 | {"native":1,"non-modeling":1} |  |
| isCompound | 通过 | {"native":3,"non-modeling":1} |  |
| isCompSolid | 通过 | {"native":1,"non-modeling":1} |  |
| isEqual | 通过 | {"native":1,"non-modeling":1} |  |
| toSVG | 通过 | {"native":1,"non-modeling":1} |  |
| toMultiviewSVG | 通过 | {"native":1,"non-modeling":1} |  |
| toPNG | 通过 | {"native":1,"non-modeling":1} |  |
| toMultiviewPNG | 通过 | {"native":1,"non-modeling":1} |  |
| edge | 通过 | {"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| circleArc | 通过 | {"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| ellipseEdge | 通过 | {"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| ellipseArc | 通过 | {"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| tangentArc | 通过 | {"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| approximatePoints | 通过 | {"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| interpolateWithTangents | 通过 | {"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| curveDegreeElevate | 通过 | {"computed":2,"non-modeling":1} | 降级：computed，待升级 |
| curveKnotInsert | 通过 | {"computed":2,"non-modeling":1} | 降级：computed，待升级 |
| curveKnotRemove | 通过 | {"computed":3,"non-modeling":1} | 降级：computed，待升级 |
| curveIsPeriodic | 通过 | {"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| faceOnSurface | 通过 | {"computed":3,"non-modeling":1} | 降级：computed，待升级 |
| nonPlanarFace | 通过 | {"computed":2,"non-modeling":1} | 降级：computed，待升级 |
| makeSolid | 通过 | {"native":1,"computed":13,"non-modeling":1} | 降级：computed，待升级 |
| reverseSurfaceU | 通过 | {"native":1,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| outerWire | 通过 | {"native":1,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| draftPrism | 通过 | {"native":1,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| containsPoint | 通过 | {"native":1,"non-modeling":1} |  |
| isInside | 通过 | {"native":1,"non-modeling":1} |  |
| distanceBetween | 通过 | {"native":2,"non-modeling":1} |  |
| inertia | 通过 | {"native":1,"non-modeling":1} |  |
| linearCenterOfMass | 通过 | {"native":1,"non-modeling":1} |  |
| volumeCenterOfMass | 通过 | {"native":1,"non-modeling":1} |  |
| shapeInfo | 通过 | {"native":1,"non-modeling":1} |  |
| faceDetails | 通过 | {"native":1,"non-modeling":1} |  |
| edgeDetails | 通过 | {"native":1,"non-modeling":1} |  |
| projectPointOnEdge | 通过 | {"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| projectPointOnFace | 通过 | {"native":1,"non-modeling":1} |  |
| classifyPointOnFace | 通过 | {"native":1,"non-modeling":1} |  |
| uvFromPoint | 通过 | {"native":1,"non-modeling":1} |  |
| vertexPosition | 通过 | {"computed":1,"non-modeling":2} | 降级：computed，待升级 |
| subShapeCount | 通过 | {"native":1,"non-modeling":1} |  |
| iterShapes | 通过 | {"native":1,"non-modeling":1} |  |
| liftCurve2d | 通过 | {"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| commonCells | 通过 | {"native":3,"non-modeling":1} |  |
| boolean | 通过 | {"native":3,"non-modeling":1} |  |
| alignTo | 通过 | {"native":2,"non-modeling":1} |  |
| faceNormal | 通过 | {"native":1,"non-modeling":1} |  |
| bboxCenter | 通过 | {"native":1,"non-modeling":1} |  |
| bboxMin | 通过 | {"native":1,"non-modeling":1} |  |
| bboxMax | 通过 | {"native":1,"non-modeling":1} |  |
| edgeRef | 通过 | {"native":1,"non-modeling":1} |  |
| faceRef | 通过 | {"native":1,"non-modeling":1} |  |
| jointTrajectory | 通过 | {"non-modeling":1} |  |
| inverseKinematics | 通过 | {"non-modeling":1} |  |
| mechanismDOF | 通过 | {"non-modeling":1} |  |
| asset | 通过 | {"non-modeling":1} |  |
| import_brep | 通过 | {"imported":1,"non-modeling":1} |  |
| import_step | 通过 | {"imported":1,"non-modeling":1} |  |
| importStep | 通过 | {"imported":1,"non-modeling":1} |  |
| fromMesh | 通过 | {"non-modeling":2,"computed":1} | 降级：computed，待升级 |
| compound | 通过 | {"native":3,"non-modeling":1} |  |
| place | 通过 | {"native":2,"non-modeling":1} |  |
| createSketch | 通过 | {"native":1,"non-modeling":1} |  |
| sketch | 通过 | {"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| beginSketch | 通过 | {"datum":2,"composed":1,"non-modeling":1} |  |
| fai_drill | 通过 | {"native":1,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| fai_drill_tapper | 通过 | {"native":1,"composed":1,"non-modeling":1} |  |
| fai_extrude | 通过 | {"native":1,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| fai_split | 通过 | {"native":1,"computed":1,"non-modeling":2} | 降级：computed，待升级 |
| group | 通过 | {"native":1,"composed":1} |  |
| assembly | 通过 | {"native":2,"composed":1,"non-modeling":1} |  |
| copy | 通过 | {"native":1,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| load | 通过 | {"imported":1,"non-modeling":1} |  |
| text | 通过 | {"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| svgExtrude | 通过 | {"non-modeling":2,"computed":1} | 降级：computed，待升级 |
| dxfExtrude | 通过 | {"non-modeling":2,"computed":1} | 降级：computed，待升级 |
| cut | 通过 | {"native":3,"non-modeling":1} |  |
| fuse | 通过 | {"native":3,"non-modeling":1} |  |
| split | 通过 | {"native":2,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| linearPattern | 通过 | {"native":1,"composed":1,"non-modeling":1} |  |
| circularPattern | 通过 | {"native":1,"composed":1,"non-modeling":1} |  |
| gridPattern | 通过 | {"native":1,"composed":1,"non-modeling":1} |  |
| rectangularPattern | 通过 | {"native":1,"composed":1,"non-modeling":1} |  |
| pattern | 通过 | {"native":1,"composed":1,"non-modeling":1} |  |
| mirrorJoin | 通过 | {"native":1,"composed":1,"non-modeling":1} |  |
| mirror | 通过 | {"native":2,"non-modeling":1} |  |
| clone | 通过 | {"native":1,"composed":1,"non-modeling":1} |  |
| setBooleanOperandValidation | 通过 | {"non-modeling":2,"native":3} |  |
| pmiItems | 通过 | {"native":1,"non-modeling":3} |  |
| pmiOn | 通过 | {"native":1,"non-modeling":3} |  |
| pmiDatums | 通过 | {"native":1,"non-modeling":3} |  |
| pmiThreads | 通过 | {"native":1,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| pmiGeneralNotes | 通过 | {"native":1,"non-modeling":2} |  |
| pmiGeneralSurfaceTextures | 通过 | {"native":1,"non-modeling":2} |  |
| pmiLocalSurfaceTextures | 通过 | {"native":1,"non-modeling":3} |  |
| formatThreadHole | 通过 | {"native":1,"computed":1,"non-modeling":2} | 降级：computed，待升级 |
| formatGeneralNote | 通过 | {"native":1,"non-modeling":3} |  |
| faceBySelector | 通过 | {"native":1,"non-modeling":2} |  |
| faceFrame | 通过 | {"native":1,"non-modeling":2,"datum":2,"composed":1} |  |
| planeFrame | 通过 | {"non-modeling":2,"datum":2,"native":1} |  |
| torus | 通过 | {"native":1,"non-modeling":1} |  |
| inspectMassProps | 通过 | {"native":1,"non-modeling":1} |  |
| area | 通过 | {"native":1,"non-modeling":1} |  |
| length | 通过 | {"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| volume | 通过 | {"native":1,"non-modeling":1} |  |
| centerOfMass | 通过 | {"native":1,"non-modeling":1} |  |
| bounds3D | 通过 | {"native":1,"non-modeling":1} |  |
| faceCount | 通过 | {"native":1,"non-modeling":1} |  |
| edgeCount | 通过 | {"native":1,"non-modeling":1} |  |
| vertexCount | 通过 | {"native":1,"non-modeling":1} |  |
| isSolid | 通过 | {"native":1,"non-modeling":1} |  |
| shapeType | 通过 | {"native":1,"non-modeling":1} |  |
| viewCamera | 通过 | {"non-modeling":1} |  |
| projectView | 通过 | {"native":1,"non-modeling":1} |  |
| projectSheet | 通过 | {"native":1,"non-modeling":1} |  |
| complexExtrude | 通过 | {"native":1,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| twistExtrude | 通过 | {"native":1,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| roof | 通过 | {"native":1,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| drill | 通过 | {"native":1,"composed":1,"non-modeling":1} |  |
| pocket | 通过 | {"native":2,"composed":1,"non-modeling":1} |  |
| boss | 通过 | {"native":2,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| thread | 通过 | {"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| convexHull | 通过 | {"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| makeBaseBox | 通过 | {"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| ellipsoid | 通过 | {"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| rotate | 通过 | {"native":1,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| applyMatrix | 通过 | {"native":2,"non-modeling":1} |  |
| locate | 通过 | {"native":1,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| offset | 通过 | {"native":1,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| heal | 通过 | {"native":1,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| simplify | 通过 | {"native":1,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| isValid | 通过 | {"native":1,"non-modeling":1} |  |
| isSameShape | 通过 | {"native":2,"non-modeling":1} |  |
| autoHeal | 通过 | {"native":1,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| fixShape | 通过 | {"native":1,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| healSolid | 通过 | {"native":1,"computed":1,"non-modeling":1} | 降级：computed，待升级 |
| fixSelfIntersection | 通过 | {"native":1,"computed":1,"non-modeling":1} | 降级：computed，待升级 |

## 降级待升级（computed，74）

| API | dispositions |
| --- | --- |
| screw | {"computed":1,"non-modeling":1} |
| sketchOnFace | {"native":1,"computed":1,"non-modeling":1} |
| sketchOnSurface | {"native":1,"computed":1,"non-modeling":1} |
| wireFromEdges | {"computed":3,"non-modeling":1} |
| faceFromWire | {"native":1,"computed":1,"non-modeling":1} |
| draft | {"native":1,"computed":1,"non-modeling":1} |
| splitByPlane | {"native":1,"computed":1,"non-modeling":2} |
| sectionByPlane | {"native":1,"computed":1,"non-modeling":1} |
| defeature | {"native":1,"computed":1,"non-modeling":1} |
| reverseShape | {"native":1,"computed":1,"non-modeling":1} |
| unifySameDomain | {"native":1,"computed":1,"non-modeling":1} |
| sew | {"native":1,"computed":4,"non-modeling":1} |
| sewAndSolidify | {"native":1,"computed":12,"non-modeling":1} |
| removeHolesFromFace | {"native":2,"computed":2,"non-modeling":1} |
| sweep | {"datum":2,"native":1,"computed":2,"non-modeling":1} |
| sweepRaw | {"datum":2,"native":1,"computed":2,"non-modeling":1} |
| loftAdvanced | {"datum":4,"native":3,"computed":1,"non-modeling":1} |
| surface | {"computed":1,"non-modeling":1} |
| solidFromFaces | {"native":1,"computed":12,"non-modeling":1} |
| halfSpace | {"native":2,"computed":1,"non-modeling":1} |
| isEdge | {"computed":1,"non-modeling":1} |
| isFace | {"native":1,"computed":1,"non-modeling":1} |
| isShell | {"native":1,"computed":4,"non-modeling":1} |
| isVertex | {"computed":1,"non-modeling":2} |
| edge | {"computed":1,"non-modeling":1} |
| circleArc | {"computed":1,"non-modeling":1} |
| ellipseEdge | {"computed":1,"non-modeling":1} |
| ellipseArc | {"computed":1,"non-modeling":1} |
| tangentArc | {"computed":1,"non-modeling":1} |
| approximatePoints | {"computed":1,"non-modeling":1} |
| interpolateWithTangents | {"computed":1,"non-modeling":1} |
| curveDegreeElevate | {"computed":2,"non-modeling":1} |
| curveKnotInsert | {"computed":2,"non-modeling":1} |
| curveKnotRemove | {"computed":3,"non-modeling":1} |
| curveIsPeriodic | {"computed":1,"non-modeling":1} |
| faceOnSurface | {"computed":3,"non-modeling":1} |
| nonPlanarFace | {"computed":2,"non-modeling":1} |
| makeSolid | {"native":1,"computed":13,"non-modeling":1} |
| reverseSurfaceU | {"native":1,"computed":1,"non-modeling":1} |
| outerWire | {"native":1,"computed":1,"non-modeling":1} |
| draftPrism | {"native":1,"computed":1,"non-modeling":1} |
| projectPointOnEdge | {"computed":1,"non-modeling":1} |
| vertexPosition | {"computed":1,"non-modeling":2} |
| liftCurve2d | {"computed":1,"non-modeling":1} |
| fromMesh | {"non-modeling":2,"computed":1} |
| sketch | {"computed":1,"non-modeling":1} |
| fai_drill | {"native":1,"computed":1,"non-modeling":1} |
| fai_extrude | {"native":1,"computed":1,"non-modeling":1} |
| fai_split | {"native":1,"computed":1,"non-modeling":2} |
| copy | {"native":1,"computed":1,"non-modeling":1} |
| text | {"computed":1,"non-modeling":1} |
| svgExtrude | {"non-modeling":2,"computed":1} |
| dxfExtrude | {"non-modeling":2,"computed":1} |
| split | {"native":2,"computed":1,"non-modeling":1} |
| pmiThreads | {"native":1,"computed":1,"non-modeling":1} |
| formatThreadHole | {"native":1,"computed":1,"non-modeling":2} |
| length | {"computed":1,"non-modeling":1} |
| complexExtrude | {"native":1,"computed":1,"non-modeling":1} |
| twistExtrude | {"native":1,"computed":1,"non-modeling":1} |
| roof | {"native":1,"computed":1,"non-modeling":1} |
| boss | {"native":2,"computed":1,"non-modeling":1} |
| thread | {"computed":1,"non-modeling":1} |
| convexHull | {"computed":1,"non-modeling":1} |
| makeBaseBox | {"computed":1,"non-modeling":1} |
| ellipsoid | {"computed":1,"non-modeling":1} |
| rotate | {"native":1,"computed":1,"non-modeling":1} |
| locate | {"native":1,"computed":1,"non-modeling":1} |
| offset | {"native":1,"computed":1,"non-modeling":1} |
| heal | {"native":1,"computed":1,"non-modeling":1} |
| simplify | {"native":1,"computed":1,"non-modeling":1} |
| autoHeal | {"native":1,"computed":1,"non-modeling":1} |
| fixShape | {"native":1,"computed":1,"non-modeling":1} |
| healSolid | {"native":1,"computed":1,"non-modeling":1} |
| fixSelfIntersection | {"native":1,"computed":1,"non-modeling":1} |

## syntax 失败（15）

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
| syntax/pos-spread-array-literal-args | spread of array literal in positional args folds | 接受并执行 | [parser] line 1: cannot statically evaluate spread in arguments (must reference an array param or literal) |

## syntax 暂时 gap（0，必须解决）

无。

## syntax 已通过（70）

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
| syntax/pos-array-index-read | 正向 | array literal with index access in args | docs/language-design.md §2.4 |  |
| syntax/pos-assigned-member-call | 正向 | assigned member method call on shape | docs/language-design.md §2.1 / §2.3 |  |
| syntax/pos-await-in-export-default | 正向 | await inside export default async container | docs/language-design.md §2.1 / §2.2 |  |
| syntax/pos-await-stripped | 正向 | optional await on statement call is stripped | docs/language-design.md §2.1 |  |
| syntax/pos-builtin-degree-converter | 正向 | DEGREE built-in converts degrees to radians | docs/language-design.md §2.7 | degraded:computed |
| syntax/pos-chained-shape-method | 正向 | chained shape method: cad.box().fillet() | docs/language-design.md §2.3 |  |
| syntax/pos-chained-sketch-builder | 正向 | chained sketch builder: beginSketch().rect().extrude() | docs/language-design.md §2.3 |  |
| syntax/pos-comments | 正向 | line and block comments | docs/language-design.md §2.2 / §2.3 |  |
| syntax/pos-const-destructure-op | 正向 | const { k } = cad.op() destructuring | docs/language-design.md §2.3 | degraded:computed |
| syntax/pos-container-api-version-header | 正向 | // apiVersion: 1 header | docs/language-design.md §2.2 |  |
| syntax/pos-container-export-default | 正向 | export default async (cad) => { … } container | docs/language-design.md §2.2 |  |
| syntax/pos-data-arrow-in-args | 正向 | pure data arrow inside comprehension expression | docs/language-design.md §2.1 (map/filter/flatMap) |  |
| syntax/pos-function-def-call | 正向 | top-level function definition called from top level | docs/language-design.md §2.1 / §2.3 |  |
| syntax/pos-function-destructure-return | 正向 | destructuring const from local function return object | docs/language-design.md §2.3 |  |
| syntax/pos-function-if-else-body | 正向 | if/else inside function body | docs/language-design.md §2.1 / §2.3 |  |
| syntax/pos-function-local-let-const-var | 正向 | local let/const/var inside function body | docs/language-design.md §2.3 |  |
| syntax/pos-function-multi-positional | 正向 | local function with several positional parameters | docs/language-design.md §2.3 |  |
| syntax/pos-function-nested-def | 正向 | nested function definition inside function body | docs/language-design.md §2.3 |  |
| syntax/pos-function-options-by-name | 正向 | local fn call: trailing object keys bind remaining params by name | docs/language-design.md §2.1 / §2.3 |  |
| syntax/pos-function-reassign-call | 正向 | re-assignment with local function call | docs/language-design.md §2.3 |  |
| syntax/pos-function-return-array | 正向 | local function returning an array | docs/language-design.md §2.3 |  |
| syntax/pos-function-side-effect-call | 正向 | bare side-effect call to local function | docs/language-design.md §2.3 |  |
| syntax/pos-global-date-now | 正向 | JS global Date (Date.now) | docs/language-design.md §2.7 |  |
| syntax/pos-global-json | 正向 | JS global JSON | docs/language-design.md §2.7 |  |
| syntax/pos-global-math | 正向 | JS global Math usable in args | docs/language-design.md §2.7 |  |
| syntax/pos-global-number-string-boolean | 正向 | JS globals Number / String / Boolean | docs/language-design.md §2.7 |  |
| syntax/pos-global-object-array | 正向 | JS globals Object / Array | docs/language-design.md §2.7 |  |
| syntax/pos-global-parseint | 正向 | JS global parseInt | docs/language-design.md §2.7 |  |
| syntax/pos-if-in-export-default | 正向 | if/else block inside export default container | docs/language-design.md §2.1 |  |
| syntax/pos-import-registered-namespace | 正向 | top-level import of a registered namespace | docs/language-design.md §2.1 |  |
| syntax/pos-let-reassign-op | 正向 | let declaration + reassignment via cad op | docs/language-design.md §2.3 |  |
| syntax/pos-logical-unary-expr | 正向 | logical and unary expressions in if condition / args | docs/language-design.md §2.1 / §2.4 |  |
| syntax/pos-negative-literal-expr | 正向 | unary minus fold on literals | docs/language-design.md §2.4 |  |
| syntax/pos-nested-call-arg | 正向 | nested namespace call as argument (query ref) | docs/language-design.md §2.4 / §2.5 |  |
| syntax/pos-param-const-fold | 正向 | const parameter folded from literal expression | docs/language-design.md §2.3 / §2.4 |  |
| syntax/pos-runtime-expression-member | 正向 | member-access chain on statement variable at runtime | docs/language-design.md §2.4 |  |
| syntax/pos-runtime-expression-var | 正向 | statement-variable expression kept as ExprIR (ternary) | docs/language-design.md §2.4 |  |
| syntax/pos-shadow-js-global | 正向 | script declaration may shadow a JS global | docs/language-design.md §2.7 |  |
| syntax/pos-template-literal-fold | 正向 | template literal folds | docs/language-design.md §2.4 |  |
| syntax/pos-ternary-fold | 正向 | ternary over literals folds | docs/language-design.md §2.4 |  |
| syntax/pos-top-level-if-else | 正向 | top-level if/else block (condition node) | docs/language-design.md §2.1 / §2.3 |  |
| syntax/pos-top-level-if-no-else | 正向 | top-level if without else | docs/language-design.md §2.1 |  |
| syntax/pos-top-return-array | 正向 | top-level return [ { shape } ] | docs/language-design.md §2.1 / §2.3 |  |
| syntax/pos-top-return-object | 正向 | top-level return { shape: … } | docs/language-design.md §2.1 / §2.3 |  |
| syntax/pos-unicode-identifier | 正向 | hand-written code may use any legal JS identifier | docs/language-design.md §2.6 |  |
| syntax/pos-unit-constants-fold | 正向 | built-in unit constants MM / CM / INCH fold statically | docs/language-design.md §2.7 |  |

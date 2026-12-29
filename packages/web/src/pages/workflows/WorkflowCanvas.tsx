// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useMemo } from 'react';
import type { DragEvent, ReactNode } from 'react';
import {
    Background,
    BackgroundVariant,
    ConnectionLineType,
    Controls,
    MiniMap,
    ReactFlow,
    type Connection,
    type OnEdgesChange,
    type OnNodesChange,
    type OnSelectionChangeFunc,
} from '@xyflow/react';
import '@xyflow/react/dist/base.css';
import Box from '@mui/material/Box';
import { MOTION, MOTION_EASING } from '../../theme/tokens.js';
import { COLOR } from '../../theme/colors.js';
import { CanvasContext, NODE_TYPES, type ICanvasContext } from './WorkflowNodes.js';
import { routeEdges, type WfEdge, type WfNode } from './graph.js';

interface Props {
    nodes: WfNode[];
    edges: WfEdge[];
    context: ICanvasContext;
    readOnly?: boolean;
    onNodesChange?: OnNodesChange<WfNode>;
    onEdgesChange?: OnEdgesChange<WfEdge>;
    onConnect?: (c: Connection) => void;
    onSelectionChange?: OnSelectionChangeFunc<WfNode, WfEdge>;
    onDrop?: (e: DragEvent<HTMLDivElement>) => void;
    height?: number | string;
    children?: ReactNode;
}

const NODE_ORIGIN: [number, number] = [0.5, 0];

/**
 * The nodes the first view frames: the top of the flow, not all of it.
 * Fitting a 40-node Delivery graph shrank every card to a few unreadable
 * pixels; this opens at the start, legible, with zoom and the minimap for
 * the rest. Tidy up still frames the whole graph — that is its job.
 */
const OPENING_NODE_COUNT = 5;
export function openingNodes(nodes: readonly WfNode[]): { id: string }[] {
    return [...nodes]
        .sort((a, b) => a.position.y - b.position.y)
        .slice(0, OPENING_NODE_COUNT)
        .map((n) => ({ id: n.id }));
}

export function WorkflowCanvas({
    nodes,
    edges,
    context,
    readOnly = false,
    onNodesChange,
    onEdgesChange,
    onConnect,
    onSelectionChange,
    onDrop,
    height = '100%',
    children,
}: Props) {
    // Target handles and lane offsets are derived from where the nodes are
    // right now, not from where they were when the graph was loaded — so a
    // dragged node redraws its edges immediately instead of at next reload.
    const routed = useMemo(() => routeEdges(nodes, edges), [nodes, edges]);

    return (
        <CanvasContext.Provider value={context}>
            <Box
                data-testid="workflow-canvas"
                onDragOver={(e) => {
                    if (readOnly) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                }}
                onDrop={readOnly ? undefined : onDrop}
                sx={{
                    position: 'relative',
                    height,
                    minHeight: 320,
                    borderRadius: '12px',
                    border: `1px solid ${COLOR.border.base}`,
                    background: COLOR.bg.surface,
                    overflow: 'hidden',
                    '& .react-flow__edge-path': { strokeWidth: 2 },
                    // Qualified with `.react-flow__edge` to outrank base.css's
                    // `.selected` rule, which otherwise greys out whichever
                    // edge you click — the one you are trying to follow.
                    '& .react-flow__edge.wf-edge-pass .react-flow__edge-path': {
                        stroke: COLOR.success.mark,
                    },
                    '& .react-flow__edge.wf-edge-fail .react-flow__edge-path': {
                        stroke: COLOR.error.mark,
                        strokeDasharray: '6 4',
                    },
                    '& .react-flow__edge.selected .react-flow__edge-path': { strokeWidth: 3.5 },
                    // Follow one line at a time. Lanes stop edges from being
                    // drawn on top of each other; this is what lets you tell
                    // which of two lines running side by side is which.
                    // base.css already gives an edge a 20px transparent
                    // interaction stroke, so the hit target is forgiving.
                    '& .react-flow__edge': {
                        transition: `opacity ${MOTION.hover}ms ${MOTION_EASING.standard}`,
                    },
                    '&:has(.react-flow__edge:hover) .react-flow__edge:not(:hover)': {
                        opacity: 0.12,
                    },
                    '&:has(.react-flow__edge.selected) .react-flow__edge:not(.selected)': {
                        opacity: 0.12,
                    },
                    '& .react-flow__controls': {
                        boxShadow: COLOR.shadow.xs,
                        borderRadius: '8px',
                        overflow: 'hidden',
                        border: `1px solid ${COLOR.border.base}`,
                    },
                    '& .react-flow__controls-button': {
                        background: COLOR.bg.elevated,
                        borderBottom: `1px solid ${COLOR.border.base}`,
                        color: COLOR.text.primary,
                        width: 28,
                        height: 28,
                        '&:hover': { background: COLOR.neutral.bg },
                        '& svg': { fill: 'currentColor', maxWidth: 12, maxHeight: 12 },
                    },
                    '& .react-flow__minimap': {
                        // On a phone it covers the steps it maps; pinch and Fit view do its job.
                        display: { xs: 'none', sm: 'block' },
                        '& svg': { width: 144, height: 96, display: 'block' },
                        background: COLOR.bg.elevated,
                        borderRadius: '8px',
                        border: `1px solid ${COLOR.border.base}`,
                        overflow: 'hidden',
                    },
                    '& .react-flow__attribution': {
                        background: 'transparent',
                        color: COLOR.text.secondary,
                        fontSize: 9,
                        '& a': { color: 'inherit' },
                    },
                    '& .react-flow__connectionline path': {
                        stroke: COLOR.border.strong,
                        strokeWidth: 2,
                    },
                }}
            >
                <ReactFlow<WfNode, WfEdge>
                    nodes={nodes}
                    edges={routed}
                    nodeTypes={NODE_TYPES}
                    connectionLineType={ConnectionLineType.SmoothStep}
                    // Positions anchor a node's top centre, so a column of
                    // cards and pills lines up whatever each node's width.
                    nodeOrigin={NODE_ORIGIN}
                    fitView
                    fitViewOptions={{ padding: 0.2, maxZoom: 1.1, nodes: openingNodes(nodes) }}
                    minZoom={0.2}
                    // Off by default, which draws a selected edge under its neighbours.
                    elevateEdgesOnSelect
                    nodesDraggable={!readOnly}
                    nodesConnectable={!readOnly}
                    elementsSelectable={!readOnly}
                    deleteKeyCode={readOnly ? null : ['Backspace', 'Delete']}
                    {...(onNodesChange ? { onNodesChange } : {})}
                    {...(onEdgesChange ? { onEdgesChange } : {})}
                    {...(onConnect ? { onConnect } : {})}
                    {...(onSelectionChange ? { onSelectionChange } : {})}
                >
                    <Background
                        variant={BackgroundVariant.Dots}
                        gap={18}
                        size={1.2}
                        color={COLOR.text.tertiary}
                    />
                    <MiniMap
                        pannable
                        zoomable
                        nodeColor={COLOR.text.tertiary}
                        maskColor={`color-mix(in srgb, ${COLOR.text.tertiary} 15%, transparent)`}
                    />
                    <Controls showInteractive={false} />
                    {children}
                </ReactFlow>
            </Box>
        </CanvasContext.Provider>
    );
}

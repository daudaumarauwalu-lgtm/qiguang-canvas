import { PLATFORM_BILLING_EVENT } from "@/services/api/platform-generation-billing";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Empty, Modal, Spin, Table, Typography, theme as antdTheme, type TableColumnsType } from "antd";
import { CircleAlert, Coins } from "lucide-react";

import { readCreditLedger, type CreditLedgerRecord } from "@/services/api/platform-account";

type CreditLedgerModalProps = {
    open: boolean;
    fallbackCredits: number;
    onCreditsLoaded: (credits: number) => void;
    onClose: () => void;
};

type LoadState = "idle" | "loading" | "loaded" | "error";

function formatLedgerTime(value: string) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function formatLedgerModel(record: CreditLedgerRecord) {
    if (record.source !== "消耗" && record.source !== "返还") return "—";
    return record.modelUsed?.trim() || "—";
}

export function CreditLedgerModal({ open, fallbackCredits, onCreditsLoaded, onClose }: CreditLedgerModalProps) {
    const { token } = antdTheme.useToken();
    const [state, setState] = useState<LoadState>("idle");
    const [credits, setCredits] = useState(fallbackCredits);
    const [records, setRecords] = useState<CreditLedgerRecord[]>([]);
    const [error, setError] = useState<string | null>(null);
    const requestGeneration = useRef(0);
    const hasVisibleResult = useRef(false);

    const load = useCallback(
        async (preserveVisibleRecords = false) => {
            const generation = ++requestGeneration.current;
            const canPreserveVisibleRecords = preserveVisibleRecords && hasVisibleResult.current;
            if (!canPreserveVisibleRecords) setState("loading");
            setError(null);
            try {
                const ledger = await readCreditLedger();
                if (generation !== requestGeneration.current) return;
                setCredits(ledger.currentCredits);
                onCreditsLoaded(ledger.currentCredits);
                setRecords(ledger.records.slice(0, 100));
                hasVisibleResult.current = true;
                setState("loaded");
            } catch (reason) {
                if (generation !== requestGeneration.current) return;
                setError(reason instanceof Error ? reason.message : "积分明细读取失败，请重试");
                if (!canPreserveVisibleRecords) setState("error");
            }
        },
        [onCreditsLoaded],
    );

    useEffect(() => {
        if (open) void load();
        else requestGeneration.current += 1;
    }, [load, open]);

    useEffect(
        () => () => {
            requestGeneration.current += 1;
        },
        [],
    );

    useEffect(() => {
        if (!open) return;
        let timer: ReturnType<typeof setTimeout>;
        const refresh = () => {
            clearTimeout(timer);
            timer = setTimeout(() => void load(true), 150);
        };
        window.addEventListener(PLATFORM_BILLING_EVENT, refresh);
        return () => {
            clearTimeout(timer);
            window.removeEventListener(PLATFORM_BILLING_EVENT, refresh);
        };
    }, [open, load]);

    const columns: TableColumnsType<CreditLedgerRecord> = [
        { title: "时间", dataIndex: "createdAt", width: 154, render: (value: string) => formatLedgerTime(value) },
        {
            title: "模型名称",
            dataIndex: "modelUsed",
            width: 180,
            ellipsis: true,
            render: (_value: string | null, record) => {
                const label = formatLedgerModel(record);
                return <Typography.Text ellipsis={{ tooltip: label }}>{label}</Typography.Text>;
            },
        },
        { title: "类型", dataIndex: "type", width: 96, ellipsis: true },
        { title: "来源", dataIndex: "source", width: 72, ellipsis: true },
        {
            title: "增减",
            dataIndex: "amount",
            align: "right",
            width: 90,
            render: (amount: number) => (
                <span style={{ color: amount > 0 ? token.colorSuccess : amount < 0 ? token.colorError : token.colorTextSecondary }}>
                    {amount > 0 ? "+" : ""}
                    {amount}
                </span>
            ),
        },
    ];

    return (
        <Modal centered width={680} open={open} title="积分明细" footer={null} onCancel={onClose}>
            <div className="mb-3 flex items-center gap-2 rounded-xl border border-current/10 px-4 py-2.5">
                <Coins className="size-5" style={{ color: token.colorPrimary }} />
                <Typography.Text type="secondary">当前余额</Typography.Text>
                <span className="ml-auto text-xl font-semibold">{credits.toLocaleString()} 积分</span>
            </div>
            {state === "loading" ? (
                <div className="flex h-56 items-center justify-center">
                    <Spin />
                </div>
            ) : null}
            {state === "error" ? (
                <div className="flex h-56 flex-col items-center justify-center gap-3 text-center">
                    <CircleAlert className="size-7" style={{ color: token.colorError }} />
                    <Typography.Text type="danger">{error}</Typography.Text>
                    <Button onClick={() => void load()}>重新读取</Button>
                </div>
            ) : null}
            {state === "loaded" && records.length === 0 ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无积分记录" /> : null}
            {state === "loaded" && error ? (
                <div className="mb-2 flex items-center gap-2 text-sm">
                    <CircleAlert className="size-4 shrink-0" style={{ color: token.colorError }} />
                    <Typography.Text type="danger">{error}，当前记录已保留</Typography.Text>
                    <Button className="ml-auto" size="small" type="link" onClick={() => void load(true)}>
                        重新读取
                    </Button>
                </div>
            ) : null}
            {state === "loaded" && records.length > 0 ? <Table<CreditLedgerRecord> rowKey="id" size="small" pagination={false} columns={columns} dataSource={records} scroll={{ x: 592, y: 360 }} /> : null}
        </Modal>
    );
}

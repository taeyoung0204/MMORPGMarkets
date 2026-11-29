import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Search } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { type User, type Row, type ApiResult, request } from "@/api";
import { money } from "@/lib/utils";

type PurchaseResult = Row & {
  orderId: number;
  orderStatus: string;
  requestedBundles: number;
  filledBundles: number;
  unfilledBundles: number;
  maxPayment: number;
  actualPayment: number;
  refund: number;
  message?: string;
};

type PendingPurchase = {
  body: string;
};

type MarketProps = {
  active: boolean;
  user: User | null;
  csrf: string;
  logout: () => void;
  loading: boolean;
  setLoading: (value: boolean) => void;
  setError: (value: string) => void;
  onRequireLogin: () => void;
  post: (
    path: string,
    body: Row,
    onSuccess?: () => void | Promise<void>,
  ) => Promise<void>;
};

const categories = ["강화 재료", "각인서", "전투 용품", "생활", "모험의 서"];

function isPositiveInteger(value: string) {
  return /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));
}

export default function Market({
  active,
  user,
  csrf,
  logout,
  loading: appLoading,
  setLoading,
  setError,
  onRequireLogin,
  post,
}: MarketProps) {
  const [category, setCategory] = useState("강화 재료");
  const [name, setName] = useState("");
  const [data, setData] = useState<ApiResult>({ rows: [] });

  const [detail, setDetail] = useState<Row | null>(null);
  const [dialogKind, setDialogKind] = useState<"detail" | "buy" | null>(null);
  const [requestedBundles, setRequestedBundles] = useState("1");
  const [quoteData, setQuoteData] = useState<Row | null>(null);
  const [confirmedAvgPrice, setConfirmedAvgPrice] = useState("");
  const [purchaseResult, setPurchaseResult] = useState<PurchaseResult | null>(
    null,
  );
  const [purchaseError, setPurchaseError] = useState("");
  const [purchaseLoading, setPurchaseLoading] = useState(false);
  const purchaseInFlightRef = useRef(false);
  const pendingPurchaseRef = useRef<PendingPurchase | null>(null);

  const loading = appLoading || purchaseLoading;
  const rows = data.rows ?? [];
  const memberId = user?.memberId;
  const requestedBundleCount = Number(requestedBundles);
  const confirmedPrice = Number(confirmedAvgPrice);
  const validPurchasePrice = isPositiveInteger(confirmedAvgPrice);
  const maxPayment =
    validPurchasePrice && Number.isSafeInteger(requestedBundleCount)
      ? confirmedPrice * requestedBundleCount
      : NaN;
  const validMaxPayment = Number.isSafeInteger(maxPayment) && maxPayment > 0;

  const load = useCallback(async () => {
    if (!user) {
      onRequireLogin();
      return;
    }

    setLoading(true);
    setError("");

    try {
      const params = new URLSearchParams();
      params.set("category", category);

      if (name.trim()) {
        params.set("name", name.trim());
      }

      const result = await request(`/market?${params}`);
      setData(result);
    } catch (e) {
      const error = e as Error & { status?: number };

      if (error.status === 401) {
        logout();
      } else {
        setError(error.message);
      }
    } finally {
      setLoading(false);
    }
  }, [user, category, name, setLoading, setError, logout, onRequireLogin]);

  useEffect(() => {
    setData({ rows: [] });
    setDetail(null);
    setDialogKind(null);
    setRequestedBundles("1");
    setQuoteData(null);
    setConfirmedAvgPrice("");
    setPurchaseResult(null);
    setPurchaseError("");
    pendingPurchaseRef.current = null;
  }, [memberId]);

  useEffect(() => {
    if (active && pendingPurchaseRef.current) setDialogKind("buy");
  }, [active]);

  async function openItem(id: number) {
    if (pendingPurchaseRef.current) {
      setDialogKind("buy");
      return;
    }

    if (!user) {
      onRequireLogin();
      return;
    }

    setLoading(true);
    setError("");
    setPurchaseError("");

    try {
      const params = new URLSearchParams({ itemId: String(id) });
      const result = await request(`/market/item?${params}`);

      setDetail({
        ...(result.item ?? {}),
        rows: result.rows ?? [],
        asOf: result.filters?.asOf,
      });
      setDialogKind("detail");
      setQuoteData(null);
      setPurchaseResult(null);
      setConfirmedAvgPrice("");
      setRequestedBundles("1");
    } catch (e) {
      const error = e as Error & { status?: number };

      if (error.status === 401) {
        logout();
      } else {
        setError(error.message);
      }
    } finally {
      setLoading(false);
    }
  }

  async function quote(id: number | undefined, bundles: string) {
    if (!id) return;

    if (pendingPurchaseRef.current) {
      setDialogKind("buy");
      return;
    }

    if (!isPositiveInteger(bundles)) {
      setError("구매 묶음 수는 1 이상의 정수여야 합니다.");
      return;
    }

    setLoading(true);
    setError("");
    setPurchaseError("");
    setQuoteData(null);
    setPurchaseResult(null);

    try {
      const params = new URLSearchParams({
        itemId: String(id),
        requestedBundles: bundles,
      });
      const result = await request(`/purchase/quote?${params}`);

      setQuoteData(result);
      setConfirmedAvgPrice(String(result.suggestedAvgPrice ?? ""));
      setDialogKind("buy");
    } catch (e) {
      const error = e as Error & { status?: number };

      if (error.status === 401) {
        logout();
      } else {
        setError(error.message);
      }
      setDialogKind(null);
    } finally {
      setLoading(false);
    }
  }

  async function purchase() {
    if (!user || !quoteData || purchaseInFlightRef.current) return;

    let pending = pendingPurchaseRef.current;

    if (!pending) {
      if (!validPurchasePrice) {
        setError("확정 평균 단가는 1 이상의 정수여야 합니다.");
        return;
      }

      const itemId = Number(quoteData.itemId ?? detail?.itemId);
      if (!Number.isSafeInteger(itemId) || itemId <= 0) {
        setError("구매할 품목 정보를 확인할 수 없습니다.");
        return;
      }

      pending = {
        body: JSON.stringify({
          quoteId: quoteData.quoteId,
          confirmedAvgPrice: confirmedPrice,
          requestKey: crypto.randomUUID(),
        }),
      };
      pendingPurchaseRef.current = pending;
    }

    purchaseInFlightRef.current = true;
    setPurchaseLoading(true);
    setError("");

    try {
      const result = await request<PurchaseResult>(
        "/purchase",
        { method: "POST", body: pending.body },
        csrf,
      );
      if (pendingPurchaseRef.current !== pending) return;
      if (!Number.isSafeInteger(result?.orderId) || result.orderId <= 0) {
        throw new Error("서버의 구매 응답을 확인할 수 없습니다.");
      }
      pendingPurchaseRef.current = null;
      setPurchaseResult(result);
      setQuoteData(null);
      setDialogKind("buy");
    } catch (e) {
      if (pendingPurchaseRef.current !== pending) return;
      const error = e as Error & { status?: number };

      if (error.status === 401) {
        logout();
      } else if (error.status && error.status < 500) {
        pendingPurchaseRef.current = null;
        setQuoteData(null);
        setPurchaseResult(null);
        setPurchaseError(
          `${error.message} 새 견적을 받아 다시 구매해야 합니다.`,
        );
        setDialogKind("detail");
      } else {
        setDialogKind("buy");
      }
    } finally {
      purchaseInFlightRef.current = false;
      setPurchaseLoading(false);
    }
  }

  return (
    <>
      {user && pendingPurchaseRef.current && dialogKind === null && (
        <Button variant="outline" onClick={() => setDialogKind("buy")}>
          진행 중인 구매 확인
        </Button>
      )}
      {/* 검색 조건 */}
      <Card>
        <CardContent className="grid gap-4 p-4 md:grid-cols-[190px_minmax(0,1fr)_auto] md:items-end">
          <div className="space-y-2">
            <Label htmlFor="category">분류</Label>
            <select
              id="category"
              className="h-10 w-full rounded-md border bg-background px-3 text-sm"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              disabled={loading}
            >
              {categories.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </div>

          <div className="space-y-2">
            <Label htmlFor="item-name">아이템 이름</Label>
            <div className="relative">
              <Search
                size={16}
                className="absolute left-3 top-3 text-muted-foreground"
              />
              <Input
                id="item-name"
                className="pl-9"
                placeholder="검색어를 입력하세요"
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && void load()}
                disabled={loading}
              />
            </div>
          </div>

          <Button onClick={() => void load()} disabled={loading}>
            검색
          </Button>
        </CardContent>
      </Card>

      {/* 검색 결과 */}
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold">검색 결과</h2>
        <span className="text-xs text-muted-foreground">
          {rows.length}개 품목
        </span>
      </div>

      <Card>
        <CardContent className="p-0">
          {rows.length ? (
            <div className="overflow-x-auto">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>품목 ID</th>
                    <th>아이템 이름</th>
                    <th>분류</th>
                    <th>묶음 크기</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.itemId}>
                      <td>{row.itemId}</td>
                      <td className="font-medium">{row.itemName}</td>
                      <td>
                        <Badge variant="secondary">{row.category}</Badge>
                      </td>
                      <td>{Number(row.bundleSize).toLocaleString("ko-KR")}</td>
                      <td>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => void openItem(row.itemId)}
                          disabled={loading}
                        >
                          매물 보기
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="empty-state">
              {loading ? "조회 중..." : "조회 결과가 없습니다."}
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog
        open={active && dialogKind !== null}
        onOpenChange={(open) => {
          if (active) setDialogKind(open ? "detail" : null);
        }}
      >
        {/* 매물 상세 Dialog */}
        {active && dialogKind === "detail" && (
          <DialogContent className="sm:max-w-2xl">
            <DialogHeader>
              <DialogTitle>{detail?.itemName ?? "매물 상세"}</DialogTitle>
              <DialogDescription>
                품목 ID {detail?.itemId} · 묶음 크기 {detail?.bundleSize} · 조회
                기준시각 {detail?.asOf ?? "-"}
              </DialogDescription>
            </DialogHeader>

            <div className="overflow-x-auto">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>매물 ID</th>
                    <th>판매자</th>
                    <th>묶음 가격</th>
                    <th>남은 묶음</th>
                    <th>등록 시각</th>
                  </tr>
                </thead>
                <tbody>
                  {(detail?.rows ?? []).map((r: Row) => (
                    <tr key={r.listingId}>
                      <td>{r.listingId}</td>
                      <td>{r.sellerNickname}</td>
                      <td>{money(r.bundlePrice)}</td>
                      <td>{r.remainingBundles}</td>
                      <td>{r.listedAt}</td>
                    </tr>
                  ))}
                </tbody>
              </table>

              {!detail?.rows?.length && (
                <div className="empty-state">매물 없음</div>
              )}
            </div>

            {purchaseError && (
              <p
                role="alert"
                className="rounded-md border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm text-destructive"
              >
                {purchaseError}
              </p>
            )}

            <DialogFooter className="items-center sm:justify-between">
              <Button
                variant="outline"
                disabled={!user || loading}
                onClick={() => {
                  if (detail?.itemId) {
                    void post("/favorites/add", { itemId: detail.itemId });
                  }
                  setDialogKind(null);
                }}
              >
                관심 등록
              </Button>

              <div className="flex w-full justify-end">
                <Input
                  className="w-36 rounded-r-none focus-visible:z-10"
                  type="number"
                  min={1}
                  step={1}
                  value={requestedBundles}
                  onChange={(e) => setRequestedBundles(e.target.value)}
                  disabled={
                    loading ||
                    !!pendingPurchaseRef.current ||
                    !detail?.rows.length
                  }
                  aria-label="구매 묶음 수"
                />
                <Button
                  className="rounded-l-none"
                  disabled={
                    !user ||
                    loading ||
                    !isPositiveInteger(requestedBundles) ||
                    !detail?.rows.length
                  }
                  onClick={() => void quote(detail?.itemId, requestedBundles)}
                >
                  구매 견적
                </Button>
              </div>
            </DialogFooter>
          </DialogContent>
        )}

        {/* 구매 견적 및 결과 Dialog */}
        {active && dialogKind === "buy" && (
          <DialogContent className="sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>
                {purchaseResult ? "구매 결과" : "구매 견적 확인"}
              </DialogTitle>
              <DialogDescription>
                {detail?.itemName ?? "아이템"} · 품목 ID {detail?.itemId}
              </DialogDescription>
            </DialogHeader>

            {purchaseResult ? (
              <div className="space-y-3">
                {purchaseResult.message && (
                  <p className="rounded-md bg-muted p-3 text-sm">
                    {purchaseResult.message}
                  </p>
                )}
                <div className="flex items-center justify-between border-b py-2 text-sm">
                  <span className="text-muted-foreground">주문 ID</span>
                  <span className="font-medium">{purchaseResult.orderId}</span>
                </div>
                <div className="flex items-center justify-between border-b py-2 text-sm">
                  <span className="text-muted-foreground">주문 상태</span>
                  <Badge
                    variant={
                      purchaseResult.orderStatus === "전량체결"
                        ? "default"
                        : "secondary"
                    }
                  >
                    {purchaseResult.orderStatus}
                  </Badge>
                </div>
                <div className="grid grid-cols-2 gap-x-6">
                  <Info
                    label="요청 묶음"
                    value={purchaseResult.requestedBundles}
                  />
                  <Info
                    label="체결 묶음"
                    value={purchaseResult.filledBundles}
                  />
                  <Info
                    label="미체결 묶음"
                    value={purchaseResult.unfilledBundles}
                  />
                  <Info
                    label="최대 지불 금액"
                    value={money(purchaseResult.maxPayment)}
                  />
                  <Info
                    label="실제 결제액"
                    value={money(purchaseResult.actualPayment)}
                  />
                  <Info label="환불액" value={money(purchaseResult.refund)} />
                </div>
              </div>
            ) : quoteData ? (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-x-6">
                  <Info label="요청 묶음" value={quoteData.requestedBundles} />
                  <Info
                    label="구매 가능 묶음"
                    value={quoteData.availableBundles}
                  />
                  <Info
                    label="추천 평균 단가"
                    value={money(quoteData.suggestedAvgPrice)}
                  />
                  <Info
                    label="견적 금액"
                    value={money(quoteData.quotedPayment)}
                  />
                  <Info
                    label="보유 골드"
                    value={money(quoteData.goldBalance)}
                  />
                  <Info
                    label="잔여 골드 (예상)"
                    value={
                      validMaxPayment
                        ? money(Number(quoteData.goldBalance) - maxPayment)
                        : "-"
                    }
                  />
                </div>

                <Separator />

                <div className="space-y-2">
                  <Label htmlFor="confirmed-avg-price">확정 평균 단가</Label>
                  <Input
                    id="confirmed-avg-price"
                    type="number"
                    min={1}
                    step={1}
                    value={confirmedAvgPrice}
                    onChange={(e) => setConfirmedAvgPrice(e.target.value)}
                    disabled={loading || !!pendingPurchaseRef.current}
                  />
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-muted-foreground">
                      최대 지불 금액
                    </span>
                    <span className="font-semibold">
                      {validMaxPayment ? money(maxPayment) : "-"}
                    </span>
                  </div>
                </div>

                {pendingPurchaseRef.current && !purchaseLoading && (
                  <p className="text-sm text-amber-600" role="status">
                    이전 구매 요청의 응답을 확인하지 못했습니다. 중복 구매를
                    방지하기 위해 동일한 요청 키와 본문으로 재전송합니다.
                  </p>
                )}
              </div>
            ) : (
              <div className="empty-state">
                구매 견적이 없습니다. 다시 견적을 조회하세요.
              </div>
            )}

            <DialogFooter className="sm:justify-between">
              {purchaseResult ? (
                <Button className="w-full" onClick={() => setDialogKind(null)}>
                  닫기
                </Button>
              ) : (
                <>
                  <Button
                    variant="outline"
                    disabled={loading || !!pendingPurchaseRef.current}
                    onClick={() => {
                      setQuoteData(null);
                      setPurchaseResult(null);
                      setDialogKind("detail");
                    }}
                  >
                    수량 변경
                  </Button>
                  <Button
                    disabled={
                      loading ||
                      !quoteData ||
                      (!pendingPurchaseRef.current && !validPurchasePrice)
                    }
                    onClick={() => void purchase()}
                  >
                    {purchaseLoading
                      ? "구매 처리 중..."
                      : pendingPurchaseRef.current
                        ? "같은 요청 재전송"
                        : "구매 확정"}
                  </Button>
                </>
              )}
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}

function Info({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b py-2 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right font-medium">{value ?? "-"}</span>
    </div>
  );
}

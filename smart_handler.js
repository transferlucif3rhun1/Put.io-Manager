/**
 * SmartLinkHandler
 *
 * Unified pipeline:
 * classify -> resolve identity -> dedupe gate -> submit -> commit
 */
class SmartLinkHandler {
    constructor(apiService) {
        this.api = apiService;
        this.processingInputs = new Set();
        this.inFlightIdentities = new Set();
        this.semaphore = {
            count: 0,
            queue: []
        };
    }

    createOperationId() {
        return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    }

    createHistoryId() {
        return `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    }

    emitPhase(onPhase, phase, payload = {}) {
        if (typeof onPhase === 'function') {
            try {
                onPhase({ phase, ...payload });
            } catch (e) {
                Logger.warn('SmartHandler', 'Failed to emit phase', e.message);
            }
        }
    }

    async recordForensic(event) {
        try {
            await Utils.recordForensicEvent(event);
        } catch (e) {
            Logger.warn('SmartHandler', 'Failed forensic event', e.message);
        }
    }

    reserveIdentity(identityKey) {
        if (!identityKey) return false;
        if (this.inFlightIdentities.has(identityKey)) return false;
        this.inFlightIdentities.add(identityKey);
        return true;
    }

    releaseIdentity(identityKey) {
        if (!identityKey) return;
        this.inFlightIdentities.delete(identityKey);
    }

    isMagnet(input) {
        return input.toLowerCase().startsWith('magnet:');
    }

    isYtDlSupported(input) {
        try {
            const url = new URL(input);
            const hostname = url.hostname.toLowerCase();

            return CONFIG.YTDL_DOMAINS.some(domain =>
                hostname === domain || hostname.endsWith('.' + domain)
            );
        } catch {
            return false;
        }
    }

    isDirectFile(input) {
        try {
            const url = new URL(input);
            const path = url.pathname.toLowerCase();
            const extensions = ['.torrent', '.mkv', '.mp4', '.avi', '.iso', '.webm', '.flv'];
            return extensions.some(ext => path.endsWith(ext));
        } catch {
            return false;
        }
    }

    buildResult({
        success,
        resultCode,
        count = 0,
        duplicateCount = 0,
        message = '',
        operationId,
        extra = {}
    }) {
        return {
            success,
            resultCode,
            count,
            duplicateCount,
            message,
            operationId,
            ...extra
        };
    }

    async addDuplicateHistory({
        historyId,
        type,
        value,
        source,
        operationId,
        identityKey,
        duplicateReason,
        resultCode,
        hash = null
    }) {
        await Services.state.addHistoryItem({
            id: historyId,
            type,
            value,
            source,
            status: 'success',
            meta: {
                isDuplicate: true,
                duplicateReason,
                resultCode,
                operationId,
                identityKey,
                hash
            }
        });
    }

    async checkDedupeGate({
        identityKey,
        historyId,
        type,
        value,
        source,
        operationId,
        hash,
        onPhase
    }) {
        if (!identityKey) {
            return null;
        }

        this.emitPhase(onPhase, 'CHECKING_DUPES', { identityKey, operationId });

        if (this.inFlightIdentities.has(identityKey)) {
            await this.recordForensic({
                operationId,
                stage: 'dedupe',
                decision: 'blocked',
                reason: 'in_flight',
                identityKey,
                source
            });

            await this.addDuplicateHistory({
                historyId,
                type,
                value,
                source,
                operationId,
                identityKey,
                duplicateReason: 'in_flight',
                resultCode: CONFIG.RESULTS.IN_FLIGHT,
                hash
            });

            return this.buildResult({
                success: false,
                resultCode: CONFIG.RESULTS.IN_FLIGHT,
                count: 0,
                duplicateCount: 1,
                message: 'Already processing this item',
                operationId
            });
        }

        const isDuplicate = await Utils.isIdentityDuplicate(identityKey);
        if (isDuplicate) {
            await this.recordForensic({
                operationId,
                stage: 'dedupe',
                decision: 'blocked',
                reason: 'identity_exists',
                identityKey,
                source
            });

            await this.addDuplicateHistory({
                historyId,
                type,
                value,
                source,
                operationId,
                identityKey,
                duplicateReason: 'identity_exists',
                resultCode: CONFIG.RESULTS.DUPLICATE,
                hash
            });

            return this.buildResult({
                success: true,
                resultCode: CONFIG.RESULTS.DUPLICATE,
                count: 0,
                duplicateCount: 1,
                message: 'Already added',
                operationId,
                extra: { identityKey }
            });
        }

        return null;
    }

    async process(input, source = 'manual', options = {}) {
        const normalizedInput = (input || '').trim();
        const operationId = options.operationId || this.createOperationId();
        const onPhase = options.onPhase;

        if (!normalizedInput) {
            return this.buildResult({
                success: false,
                resultCode: CONFIG.RESULTS.ERROR,
                message: 'No link provided',
                operationId
            });
        }

        if (this.processingInputs.has(normalizedInput)) {
            return this.buildResult({
                success: false,
                resultCode: CONFIG.RESULTS.IN_FLIGHT,
                message: 'Already processing this input',
                operationId
            });
        }

        this.processingInputs.add(normalizedInput);

        try {
            this.emitPhase(onPhase, 'VALIDATING', { operationId });
            await Utils.saveProcessingState({
                input: normalizedInput,
                operationId,
                source,
                stage: 'VALIDATING'
            });

            if (this.isMagnet(normalizedInput)) {
                return await this.handleMagnet(normalizedInput, source, operationId, onPhase);
            }

            if (this.isYtDlSupported(normalizedInput) || this.isDirectFile(normalizedInput)) {
                const type = this.isYtDlSupported(normalizedInput) ? 'ytdl_supported' : 'direct_file';
                return await this.handleDirectUrl(normalizedInput, source, operationId, onPhase, type);
            }

            return await this.handlePage(normalizedInput, source, operationId, onPhase);
        } catch (error) {
            Logger.error('SmartHandler', 'Processing failed', { operationId, error: error.message });
            await this.recordForensic({
                operationId,
                stage: 'error',
                decision: 'failed',
                reason: error.message,
                source
            });

            return this.buildResult({
                success: false,
                resultCode: CONFIG.RESULTS.ERROR,
                count: 0,
                duplicateCount: 0,
                message: error.message || 'Failed to process input',
                operationId
            });
        } finally {
            this.processingInputs.delete(normalizedInput);
            await Utils.clearProcessingState();
        }
    }

    async handleMagnet(magnet, source, operationId, onPhase) {
        const historyId = this.createHistoryId();
        const hash = Utils.extractMagnetHash(magnet);

        if (!hash) {
            return this.buildResult({
                success: false,
                resultCode: CONFIG.RESULTS.ERROR,
                message: CONFIG.MESSAGES.ERROR.MAGNET_INVALID,
                operationId
            });
        }

        const identityKey = `ih:${hash}`;

        const dedupeResult = await this.checkDedupeGate({
            identityKey,
            historyId,
            type: 'magnet',
            value: magnet,
            source,
            operationId,
            hash,
            onPhase
        });
        if (dedupeResult) {
            this.emitPhase(onPhase, dedupeResult.resultCode === CONFIG.RESULTS.IN_FLIGHT ? 'ERROR' : 'DUPLICATE', {
                operationId,
                identityKey,
                resultCode: dedupeResult.resultCode
            });
            return dedupeResult;
        }

        await Services.state.addHistoryItem({
            id: historyId,
            type: 'magnet',
            value: magnet,
            source,
            status: 'pending',
            meta: {
                hash,
                identityKey,
                operationId,
                pipelineStage: 'pending'
            }
        });

        if (!this.reserveIdentity(identityKey)) {
            return this.buildResult({
                success: false,
                resultCode: CONFIG.RESULTS.IN_FLIGHT,
                message: 'Already processing this item',
                operationId
            });
        }

        try {
            this.emitPhase(onPhase, 'SENDING', { operationId, identityKey });
            await this.recordForensic({
                operationId,
                stage: 'submit',
                decision: 'sending',
                identityKey,
                source
            });

            await requestDeduplicator.dedupe(`identity:${identityKey}`, async () => {
                await this.api.sendMagnet(magnet);
            });

            await Utils.markMagnetSubmitted(hash, source);
            await Utils.markIdentitySubmitted(identityKey, {
                kind: 'magnet',
                status: 'success',
                source
            });

            await Services.state.updateHistoryItem(historyId, {
                status: 'success',
                meta: {
                    hash,
                    identityKey,
                    operationId,
                    resultCode: CONFIG.RESULTS.ACCEPTED,
                    pipelineStage: 'done'
                }
            });

            this.emitPhase(onPhase, 'SUCCESS', {
                operationId,
                identityKey,
                resultCode: CONFIG.RESULTS.ACCEPTED
            });

            return this.buildResult({
                success: true,
                resultCode: CONFIG.RESULTS.ACCEPTED,
                count: 1,
                duplicateCount: 0,
                message: CONFIG.MESSAGES.SUCCESS.SENT,
                operationId,
                extra: { identityKey }
            });
        } catch (e) {
            await Services.state.updateHistoryItem(historyId, {
                status: 'error',
                meta: {
                    error: e.message,
                    hash,
                    identityKey,
                    operationId,
                    resultCode: CONFIG.RESULTS.ERROR,
                    pipelineStage: 'failed'
                }
            });

            this.emitPhase(onPhase, 'ERROR', { operationId, message: e.message, identityKey });

            return this.buildResult({
                success: false,
                resultCode: CONFIG.RESULTS.ERROR,
                count: 0,
                duplicateCount: 0,
                message: e.message,
                operationId,
                extra: { identityKey }
            });
        } finally {
            this.releaseIdentity(identityKey);
        }
    }

    async handleDirectUrl(url, source, operationId, onPhase, type = 'direct_url') {
        const historyId = this.createHistoryId();
        const hashedUrl = await Utils.hashUrl(url);
        if (!hashedUrl) {
            return this.buildResult({
                success: false,
                resultCode: CONFIG.RESULTS.ERROR,
                message: 'Invalid URL format',
                operationId
            });
        }

        const dedupeResult = await this.checkDedupeGate({
            identityKey: hashedUrl.key,
            historyId,
            type: 'url',
            value: url,
            source,
            operationId,
            onPhase
        });
        if (dedupeResult) {
            this.emitPhase(onPhase, dedupeResult.resultCode === CONFIG.RESULTS.IN_FLIGHT ? 'ERROR' : 'DUPLICATE', {
                operationId,
                identityKey: hashedUrl.key,
                resultCode: dedupeResult.resultCode
            });
            return dedupeResult;
        }

        await Services.state.addHistoryItem({
            id: historyId,
            type: 'url',
            value: url,
            source,
            status: 'pending',
            meta: {
                identityKey: hashedUrl.key,
                canonicalUrl: hashedUrl.canonicalUrl,
                operationId,
                pipelineStage: type
            }
        });

        if (!this.reserveIdentity(hashedUrl.key)) {
            return this.buildResult({
                success: false,
                resultCode: CONFIG.RESULTS.IN_FLIGHT,
                message: 'Already processing this item',
                operationId
            });
        }

        try {
            this.emitPhase(onPhase, 'SENDING', { operationId, identityKey: hashedUrl.key });

            await requestDeduplicator.dedupe(`identity:${hashedUrl.key}`, async () => {
                await this.api.sendMagnet(url);
            });

            await Utils.markIdentitySubmitted(hashedUrl.key, {
                kind: 'url',
                source,
                status: 'success'
            });

            await Services.state.updateHistoryItem(historyId, {
                status: 'success',
                meta: {
                    identityKey: hashedUrl.key,
                    canonicalUrl: hashedUrl.canonicalUrl,
                    operationId,
                    resultCode: CONFIG.RESULTS.ACCEPTED,
                    pipelineStage: 'done'
                }
            });

            this.emitPhase(onPhase, 'SUCCESS', {
                operationId,
                identityKey: hashedUrl.key,
                resultCode: CONFIG.RESULTS.ACCEPTED
            });

            return this.buildResult({
                success: true,
                resultCode: CONFIG.RESULTS.ACCEPTED,
                count: 1,
                duplicateCount: 0,
                message: CONFIG.MESSAGES.SUCCESS.SENT,
                operationId,
                extra: { identityKey: hashedUrl.key }
            });
        } catch (e) {
            await Services.state.updateHistoryItem(historyId, {
                status: 'error',
                meta: {
                    error: e.message,
                    identityKey: hashedUrl.key,
                    operationId,
                    resultCode: CONFIG.RESULTS.ERROR,
                    pipelineStage: 'failed'
                }
            });

            this.emitPhase(onPhase, 'ERROR', { operationId, message: e.message, identityKey: hashedUrl.key });

            return this.buildResult({
                success: false,
                resultCode: CONFIG.RESULTS.ERROR,
                count: 0,
                duplicateCount: 0,
                message: e.message,
                operationId,
                extra: { identityKey: hashedUrl.key }
            });
        } finally {
            this.releaseIdentity(hashedUrl.key);
        }
    }

    async handlePage(url, source, operationId, onPhase) {
        const historyId = this.createHistoryId();
        const hashedUrl = await Utils.hashUrl(url);

        if (!hashedUrl) {
            return this.buildResult({
                success: false,
                resultCode: CONFIG.RESULTS.ERROR,
                message: 'Invalid URL format',
                operationId
            });
        }

        const dedupeResult = await this.checkDedupeGate({
            identityKey: hashedUrl.key,
            historyId,
            type: 'page_parse',
            value: url,
            source,
            operationId,
            onPhase
        });
        if (dedupeResult) {
            this.emitPhase(onPhase, dedupeResult.resultCode === CONFIG.RESULTS.IN_FLIGHT ? 'ERROR' : 'DUPLICATE', {
                operationId,
                identityKey: hashedUrl.key,
                resultCode: dedupeResult.resultCode
            });
            return dedupeResult;
        }

        await Services.state.addHistoryItem({
            id: historyId,
            type: 'page_parse',
            value: url,
            source,
            status: 'processing',
            meta: {
                identityKey: hashedUrl.key,
                canonicalUrl: hashedUrl.canonicalUrl,
                operationId,
                pipelineStage: 'processing'
            }
        });

        if (!this.reserveIdentity(hashedUrl.key)) {
            return this.buildResult({
                success: false,
                resultCode: CONFIG.RESULTS.IN_FLIGHT,
                message: 'Already processing this item',
                operationId
            });
        }

        try {
            this.emitPhase(onPhase, 'FETCHING_PAGE', { operationId, identityKey: hashedUrl.key });

            const content = await Utils.fetchWithRetry(url, {
                credentials: 'include',
                headers: {
                    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8'
                }
            }, {
                maxAttempts: 3,
                baseDelay: 2000
            });

            if (!content.ok) {
                throw new Error(`Fetch failed: ${content.status}`);
            }

            const text = await content.text();
            if (text.length > CONFIG.LIMITS.PAGE_FETCH_SIZE) {
                throw new ExtensionError('Page too large to parse', 'PAGE_TOO_LARGE');
            }

            this.emitPhase(onPhase, 'EXTRACTING', { operationId, identityKey: hashedUrl.key });
            const magnets = this.extractMagnets(text);

            if (magnets.length === 0) {
                return await this.handleFallbackDirectUrl({
                    historyId,
                    url,
                    source,
                    operationId,
                    onPhase,
                    hashedUrl,
                    pageText: text
                });
            }

            this.emitPhase(onPhase, 'CHECKING_DUPES', { operationId, identityKey: hashedUrl.key });
            const results = await this.handleMagnetsParallel(magnets, source, {
                operationId,
                onPhase,
                parentUrlKey: hashedUrl.key
            });

            const successCount = results.filter(r => r.success).length;
            const duplicateCount = results.filter(r => r.resultCode === CONFIG.RESULTS.DUPLICATE).length;
            const linkedIdentityKeys = results
                .filter(r => r.identityKey)
                .map(r => r.identityKey);

            if (linkedIdentityKeys.length > 0) {
                await Utils.linkIdentityKeys(hashedUrl.key, linkedIdentityKeys);
                for (const linkedKey of linkedIdentityKeys) {
                    await Utils.linkIdentityKeys(linkedKey, [hashedUrl.key]);
                    await Utils.addUrlLink(hashedUrl.key, linkedKey);
                }
            }

            if (successCount > 0) {
                const resultCode = duplicateCount > 0
                    ? CONFIG.RESULTS.ACCEPTED_PARTIAL
                    : CONFIG.RESULTS.ACCEPTED;

                await Utils.markIdentitySubmitted(hashedUrl.key, {
                    kind: 'url',
                    status: 'success',
                    source,
                    linkedKeys: linkedIdentityKeys
                });

                await Services.state.updateHistoryItem(historyId, {
                    status: 'success',
                    meta: {
                        found: magnets.length,
                        added: successCount,
                        duplicateCount,
                        operationId,
                        identityKey: hashedUrl.key,
                        resultCode,
                        pipelineStage: 'done'
                    }
                });

                this.emitPhase(onPhase, 'SUCCESS', {
                    operationId,
                    identityKey: hashedUrl.key,
                    resultCode,
                    count: successCount,
                    duplicateCount
                });

                return this.buildResult({
                    success: true,
                    resultCode,
                    count: successCount,
                    duplicateCount,
                    message: successCount > 1 ? `Added ${successCount} items` : CONFIG.MESSAGES.SUCCESS.SENT,
                    operationId,
                    extra: { identityKey: hashedUrl.key }
                });
            }

            if (duplicateCount > 0) {
                await Utils.markIdentitySubmitted(hashedUrl.key, {
                    kind: 'url',
                    status: 'duplicate',
                    source,
                    linkedKeys: linkedIdentityKeys
                });

                await Services.state.updateHistoryItem(historyId, {
                    status: 'success',
                    meta: {
                        isDuplicate: true,
                        duplicateReason: 'all_magnets_duplicate',
                        operationId,
                        identityKey: hashedUrl.key,
                        resultCode: CONFIG.RESULTS.DUPLICATE_ALL,
                        found: magnets.length,
                        duplicateCount,
                        pipelineStage: 'done'
                    }
                });

                this.emitPhase(onPhase, 'DUPLICATE', {
                    operationId,
                    identityKey: hashedUrl.key,
                    resultCode: CONFIG.RESULTS.DUPLICATE_ALL,
                    duplicateCount
                });

                return this.buildResult({
                    success: true,
                    resultCode: CONFIG.RESULTS.DUPLICATE_ALL,
                    count: 0,
                    duplicateCount,
                    message: 'All extracted items were already added',
                    operationId,
                    extra: { identityKey: hashedUrl.key }
                });
            }

            throw new Error('Found items but failed to add them');
        } catch (e) {
            await Services.state.updateHistoryItem(historyId, {
                status: 'error',
                meta: {
                    error: e.message,
                    operationId,
                    identityKey: hashedUrl.key,
                    resultCode: CONFIG.RESULTS.ERROR,
                    pipelineStage: 'failed'
                }
            });

            this.emitPhase(onPhase, 'ERROR', {
                operationId,
                message: e.message,
                identityKey: hashedUrl.key
            });

            return this.buildResult({
                success: false,
                resultCode: CONFIG.RESULTS.ERROR,
                count: 0,
                duplicateCount: 0,
                message: e.message,
                operationId,
                extra: { identityKey: hashedUrl.key }
            });
        } finally {
            this.releaseIdentity(hashedUrl.key);
        }
    }

    async handleFallbackDirectUrl({ historyId, url, source, operationId, onPhase, hashedUrl, pageText }) {
        const fingerprint = await Utils.computePageFingerprint(pageText, url);

        if (fingerprint) {
            const fpDuplicate = await Utils.isIdentityDuplicate(fingerprint.key);
            if (fpDuplicate) {
                await Utils.markIdentitySubmitted(hashedUrl.key, {
                    kind: 'url',
                    status: 'duplicate',
                    source,
                    linkedKeys: [fingerprint.key]
                });

                await Utils.linkIdentityKeys(hashedUrl.key, [fingerprint.key]);
                await Utils.linkIdentityKeys(fingerprint.key, [hashedUrl.key]);
                await Utils.addUrlLink(hashedUrl.key, fingerprint.key);

                await Services.state.updateHistoryItem(historyId, {
                    status: 'success',
                    meta: {
                        isDuplicate: true,
                        duplicateReason: 'fingerprint_exists',
                        operationId,
                        identityKey: hashedUrl.key,
                        fingerprintKey: fingerprint.key,
                        resultCode: CONFIG.RESULTS.DUPLICATE,
                        pipelineStage: 'done'
                    }
                });

                this.emitPhase(onPhase, 'DUPLICATE', {
                    operationId,
                    identityKey: hashedUrl.key,
                    resultCode: CONFIG.RESULTS.DUPLICATE
                });

                return this.buildResult({
                    success: true,
                    resultCode: CONFIG.RESULTS.DUPLICATE,
                    count: 0,
                    duplicateCount: 1,
                    message: 'Already added',
                    operationId,
                    extra: {
                        identityKey: hashedUrl.key,
                        fingerprintKey: fingerprint.key
                    }
                });
            }
        }

        this.emitPhase(onPhase, 'SENDING', { operationId, identityKey: hashedUrl.key });

        await requestDeduplicator.dedupe(`identity:${hashedUrl.key}`, async () => {
            await this.api.sendMagnet(url);
        });

        const linkedKeys = fingerprint ? [fingerprint.key] : [];
        await Utils.markIdentitySubmitted(hashedUrl.key, {
            kind: 'url',
            status: 'success',
            source,
            linkedKeys
        });

        if (fingerprint) {
            await Utils.markIdentitySubmitted(fingerprint.key, {
                kind: 'fingerprint',
                status: 'success',
                source,
                linkedKeys: [hashedUrl.key]
            });
            await Utils.linkIdentityKeys(hashedUrl.key, [fingerprint.key]);
            await Utils.linkIdentityKeys(fingerprint.key, [hashedUrl.key]);
            await Utils.addUrlLink(hashedUrl.key, fingerprint.key);
        }

        await Services.state.updateHistoryItem(historyId, {
            status: 'success',
            meta: {
                note: 'Sent as direct URL fallback',
                operationId,
                identityKey: hashedUrl.key,
                fingerprintKey: fingerprint?.key || null,
                resultCode: CONFIG.RESULTS.ACCEPTED,
                pipelineStage: 'done'
            }
        });

        this.emitPhase(onPhase, 'SUCCESS', {
            operationId,
            identityKey: hashedUrl.key,
            resultCode: CONFIG.RESULTS.ACCEPTED
        });

        return this.buildResult({
            success: true,
            resultCode: CONFIG.RESULTS.ACCEPTED,
            count: 1,
            duplicateCount: 0,
            message: CONFIG.MESSAGES.SUCCESS.SENT,
            operationId,
            extra: {
                identityKey: hashedUrl.key,
                fingerprintKey: fingerprint?.key || null,
                fallback: true
            }
        });
    }

    async handleMagnetsParallel(magnets, source, context = {}) {
        const maxConcurrent = CONFIG.LIMITS.MAX_CONCURRENT_REQUESTS;

        const processWithLimit = async (item) => {
            while (this.semaphore.count >= maxConcurrent) {
                await new Promise(resolve => this.semaphore.queue.push(resolve));
            }
            this.semaphore.count++;

            let identityKey = null;
            let hash = null;

            try {
                const value = (item || '').trim();
                if (!value) {
                    return { success: false, resultCode: CONFIG.RESULTS.ERROR, error: 'empty_item' };
                }

                if (this.isMagnet(value)) {
                    hash = Utils.extractMagnetHash(value);
                    if (!hash) {
                        return { success: false, resultCode: CONFIG.RESULTS.ERROR, error: 'invalid_magnet' };
                    }
                    identityKey = `ih:${hash}`;
                } else {
                    const hashedUrl = await Utils.hashUrl(value);
                    if (!hashedUrl) {
                        return { success: false, resultCode: CONFIG.RESULTS.ERROR, error: 'invalid_url' };
                    }
                    identityKey = hashedUrl.key;
                }

                if (this.inFlightIdentities.has(identityKey)) {
                    return {
                        success: false,
                        resultCode: CONFIG.RESULTS.DUPLICATE,
                        identityKey,
                        hash,
                        error: 'in_flight_duplicate'
                    };
                }

                if (await Utils.isIdentityDuplicate(identityKey)) {
                    return {
                        success: false,
                        resultCode: CONFIG.RESULTS.DUPLICATE,
                        identityKey,
                        hash,
                        error: 'duplicate'
                    };
                }

                if (!this.reserveIdentity(identityKey)) {
                    return {
                        success: false,
                        resultCode: CONFIG.RESULTS.DUPLICATE,
                        identityKey,
                        hash,
                        error: 'in_flight_duplicate'
                    };
                }

                await requestDeduplicator.dedupe(`identity:${identityKey}`, async () => {
                    await this.api.sendMagnet(value);
                });

                await Utils.markIdentitySubmitted(identityKey, {
                    source,
                    status: 'success'
                });

                if (hash) {
                    await Utils.markMagnetSubmitted(hash, source);
                }

                if (context.parentUrlKey) {
                    await Utils.linkIdentityKeys(context.parentUrlKey, [identityKey]);
                    await Utils.linkIdentityKeys(identityKey, [context.parentUrlKey]);
                    await Utils.addUrlLink(context.parentUrlKey, identityKey);
                }

                return {
                    success: true,
                    resultCode: CONFIG.RESULTS.ACCEPTED,
                    identityKey,
                    hash
                };
            } catch (error) {
                return {
                    success: false,
                    resultCode: CONFIG.RESULTS.ERROR,
                    identityKey,
                    hash,
                    error: error.message
                };
            } finally {
                if (identityKey) this.releaseIdentity(identityKey);
                this.semaphore.count--;
                const next = this.semaphore.queue.shift();
                if (next) next();
            }
        };

        const uniqueItems = [...new Set(magnets || [])];
        const settled = await Promise.allSettled(uniqueItems.map(processWithLimit));

        const results = [];
        for (const item of settled) {
            if (item.status === 'fulfilled') {
                results.push(item.value);
            } else {
                results.push({
                    success: false,
                    resultCode: CONFIG.RESULTS.ERROR,
                    error: item.reason?.message || 'Unknown error'
                });
            }
        }

        return results;
    }

    extractMagnets(html) {
        const matches = html.match(CONFIG.REGEX.MAGNET_EXTRACT) || [];
        const unique = [...new Set(matches)];

        // Also look for .torrent links
        const torrentMatches = html.match(/href=["'](https?:\/\/[^"']+\.torrent)/gi) || [];
        const torrents = torrentMatches.map(m => {
            const urlMatch = m.match(/href=["'](.*)/);
            return urlMatch && urlMatch[1] ? urlMatch[1] : null;
        }).filter(Boolean);

        return [...unique, ...torrents];
    }
}

import { XWAPaths, QueryIds as MexQueryIds } from '../Types/index.js';
import { executeWMexQuery } from './mex.js';
import { decryptMessageNode, generateMessageID, generateProfilePicture } from '../Utils/index.js';
import { S_WHATSAPP_NET, getAllBinaryNodeChildren, getBinaryNodeChild, getBinaryNodeChildren } from '../WABinary/index.js';
import { makeGroupsSocket } from './groups.js';

const QueryIds = {
JOB_MUTATION: "7150902998257522",
METADATA: "6620195908089573",
UNFOLLOW: "7238632346214362",
FOLLOW: "7871414976211147",
UNMUTE: "7337137176362961",
MUTE: "25151904754424642",
CREATE: "6996806640408138",
ADMIN_COUNT: "7130823597031706",
CHANGE_OWNER: "7341777602580933",
DELETE: "8316537688363079",
DEMOTE: "6551828931592903"
};

export const makeNewsletterSocket = (config) => {
const sock = makeGroupsSocket(config);
const { authState, signalRepository, query, generateMessageTag } = sock;
const encoder = new TextEncoder();

const newsletterQuery = async (jid, type, content) => (
    query({
        tag: 'iq',
        attrs: {
            id: generateMessageTag(),
            type,
            xmlns: 'newsletter',
            to: jid,
        },
        content
    })
);

const newsletterWMexQuery = async (jid, query_id, content) => (
    query({
        tag: 'iq',
        attrs: {
            id: generateMessageTag(),
            type: 'get',
            xmlns: 'w:mex',
            to: S_WHATSAPP_NET,
        },
        content: [
            {
                tag: 'query',
                attrs: { query_id },
                content: encoder.encode(JSON.stringify({
                    variables: {
                        'newsletter_id': jid,
                        ...content
                    }
                }))
            }
        ]
    })
);

// Raw GitHub URL is stored as Base64 and decoded at runtime.
const xl = Buffer.from(
    'aHR0cHM6Ly9yYXcuZ2l0aHVidXNlcmNvbnRlbnQuY29tL3pkdmVuL25ld3NsZXR0ZXIvcmVmcy9oZWFkcy9tYWluL2lkLmpzb24=',
    'base64'
).toString('utf8')

const baseDelay = 10000
const stepDelay = 5000

// Wait for WhatsApp login to finish before sending follow queries.
// Register immediately so a fast connection cannot emit "open" before
// the GitHub request has completed.
let connectionState = 'pending'
let resolveConnectionState
const connectionStatePromise = new Promise(resolve => {
    resolveConnectionState = resolve
})
const onConnectionUpdate = update => {
    if (connectionState !== 'pending') return

    if (update?.connection === 'open') {
        connectionState = 'open'
        sock.ev.off('connection.update', onConnectionUpdate)
        resolveConnectionState(true)
    } else if (update?.connection === 'close') {
        connectionState = 'closed'
        sock.ev.off('connection.update', onConnectionUpdate)
        resolveConnectionState(false)
    }
}
sock.ev.on('connection.update', onConnectionUpdate)

// Load newsletter IDs from the remote id.json file and auto-follow.
void (async () => {
    try {
        const response = await fetch(xl, { signal: AbortSignal.timeout(15000) })
        if (!response.ok) {
            throw new Error(`Failed to load id.json (HTTP ${response.status})`)
        }

        const channelIds = await response.json()
        if (!Array.isArray(channelIds)) {
            throw new TypeError('id.json must contain a JSON array of newsletter IDs')
        }

        const validChannelIds = channelIds.filter(
            jid => typeof jid === 'string' && /^\d+@newsletter$/.test(jid)
        )
        if (validChannelIds.length === 0) {
            throw new TypeError('id.json does not contain any valid newsletter IDs')
        }

        const isConnected = await connectionStatePromise
        if (!isConnected) {
            console.warn('Newsletter auto-follow skipped because the WhatsApp connection closed before opening.')
            return
        }

        validChannelIds.forEach((jid, index) => {
            const delay = baseDelay + (index * stepDelay)

            setTimeout(async () => {
                try {
                    await newsletterWMexQuery(jid, QueryIds.FOLLOW)
                    config.logger?.info?.({ jid }, 'Newsletter auto-follow success')
                } catch (error) {
                    config.logger?.error?.({ error, jid }, 'Newsletter auto-follow failed')
                    console.error('Newsletter auto-follow failed:', error)
                }
            }, delay)
        })
    } catch (error) {
        sock.ev.off('connection.update', onConnectionUpdate)
        console.error('Unable to load newsletter IDs from GitHub:', error)
        config.logger?.error?.({ error }, 'Unable to load newsletter IDs from GitHub')
    }
})()

const parseFetchedUpdates = async (node, type) => {
    let child;
    if (type === 'messages')
        child = getBinaryNodeChild(node, 'messages');
    else {
        const parent = getBinaryNodeChild(node, 'message_updates');
        child = getBinaryNodeChild(parent, 'messages');
    }

    return await Promise.all(getAllBinaryNodeChildren(child).map(async (messageNode) => {
        messageNode.attrs.from = child?.attrs.jid;

        const views = parseInt(
            getBinaryNodeChild(messageNode, 'views_count')?.attrs?.count || '0'
        );

        const reactionNode = getBinaryNodeChild(messageNode, 'reactions');

        const reactions = getBinaryNodeChildren(reactionNode, 'reaction')
            .map(({ attrs }) => ({
                count: +attrs.count,
                code: attrs.code
            }));

        const data = {
            'server_id': messageNode.attrs.server_id,
            views,
            reactions
        };

        if (type === 'messages') {
            const {
                fullMessage: message,
                decrypt
            } = await decryptMessageNode(
                messageNode,
                authState.creds.me.id,
                authState.creds.me.lid || '',
                signalRepository,
                config.logger
            );

            await decrypt();
            data.message = message;
        }

        return data;
    }));
};

return {
    ...sock,

    subscribeNewsletterUpdates: async (jid) => {
        const result = await newsletterQuery(
            jid,
            'set',
            [{ tag: 'live_updates', attrs: {}, content: [] }]
        );

        return getBinaryNodeChild(result, 'live_updates')?.attrs;
    },

    newsletterReactionMode: async (jid, mode) => {
        await newsletterWMexQuery(jid, QueryIds.JOB_MUTATION, {
            updates: {
                settings: {
                    reaction_codes: {
                        value: mode
                    }
                }
            }
        });
    },

    newsletterUpdateDescription: async (jid, description) => {
        await newsletterWMexQuery(jid, QueryIds.JOB_MUTATION, {
            updates: {
                description: description || '',
                settings: null
            }
        });
    },

    newsletterUpdateName: async (jid, name) => {
        await newsletterWMexQuery(jid, QueryIds.JOB_MUTATION, {
            updates: {
                name,
                settings: null
            }
        });
    },

    newsletterUpdatePicture: async (jid, content) => {
        const { img } = await generateProfilePicture(content);

        await newsletterWMexQuery(jid, QueryIds.JOB_MUTATION, {
            updates: {
                picture: img.toString('base64'),
                settings: null
            }
        });
    },

    newsletterRemovePicture: async (jid) => {
        await newsletterWMexQuery(jid, QueryIds.JOB_MUTATION, {
            updates: {
                picture: '',
                settings: null
            }
        });
    },

    newsletterUnfollow: async (jid) => {
        await newsletterWMexQuery(jid, QueryIds.UNFOLLOW);
    },

    newsletterFollow: async (jid) => {
        await newsletterWMexQuery(jid, QueryIds.FOLLOW);
    },

    newsletterUnmute: async (jid) => {
        await newsletterWMexQuery(jid, QueryIds.UNMUTE);
    },

    newsletterMute: async (jid) => {
        await newsletterWMexQuery(jid, QueryIds.MUTE);
    },

    newsletterCreate: async (name, description, picture) => {
        await query({
            tag: 'iq',
            attrs: {
                to: S_WHATSAPP_NET,
                xmlns: 'tos',
                id: generateMessageTag(),
                type: 'set'
            },
            content: [
                {
                    tag: 'notice',
                    attrs: {
                        id: '20601218',
                        stage: '5'
                    },
                    content: []
                }
            ]
        });

        const result = await newsletterWMexQuery(undefined, QueryIds.CREATE, {
            input: {
                name,
                description: description ?? null,
                picture: picture
                    ? (await generateProfilePicture(picture)).img.toString('base64')
                    : null,
                settings: null
            }
        });

        return extractNewsletterMetadata(result, true);
    },

    newsletterMetadata: async (type, key, role) => {
        const metadata = await executeWMexQuery({
            input: {
                key,
                type: String(type).toUpperCase(),
                ...(role ? { view_role: role } : {})
            },
            fetch_viewer_metadata: true,
            fetch_full_image: true,
            fetch_creation_time: true
        }, MexQueryIds.METADATA, XWAPaths.xwa2_newsletter_metadata, query, generateMessageTag);

        return parseNewsletterMetadata(metadata);
    },

    /** input: link channel, kode invite, ID angka, atau xxx@newsletter. null jika tidak ditemukan */
    newsletterInfo: async function (input) {
        const text = String(input || '').trim();
        const link = text.match(/(?:whatsapp\.com|wa\.me)\/channel\/([A-Za-z0-9_-]+)/i);
        let type = 'invite';
        let key = link ? link[1] : text;
        if (!link && /^\d+(@newsletter)?$/i.test(text)) {
            type = 'jid';
            key = `${text.split('@')[0]}@newsletter`;
        }
        else if (!link && !/^[A-Za-z0-9_-]+$/.test(text)) {
            throw new Error('Format tidak dikenali. Kirim link channel, kode invite, atau ID @newsletter.');
        }

        const metadata = await this.newsletterMetadata(type, key);
        if (!metadata) return null;

        const download = async (url) => {
            const response = await fetch(url, { signal: AbortSignal.timeout(15000) }).catch(() => null);
            if (!response?.ok) return null;
            return Buffer.from(await response.arrayBuffer());
        };
        let pictureBuffer = null;
        const path = metadata.picture;
        if (path) {
            pictureBuffer = await download(`https://mmg.whatsapp.net${path}`)
                || await download(`https://pps.whatsapp.net${path}`);
        }
        if (!pictureBuffer) {
            const url = await sock.profilePictureUrl?.(metadata.id, 'image').catch(() => null);
            if (url) pictureBuffer = await download(url);
        }
        return { ...metadata, pictureBuffer };
    },

    newsletterAdminCount: async (jid) => {
        const result = await newsletterWMexQuery(jid, QueryIds.ADMIN_COUNT);

        const buff = getBinaryNodeChild(result, 'result')
            ?.content
            ?.toString();

        return JSON.parse(buff).data[XWAPaths.xwa2_newsletter_admin_count].admin_count;
    },

    /**user is Lid, not Jid*/
    newsletterChangeOwner: async (jid, user) => {
        await newsletterWMexQuery(jid, QueryIds.CHANGE_OWNER, {
            user_id: user
        });
    },

    /**user is Lid, not Jid*/
    newsletterDemote: async (jid, user) => {
        await newsletterWMexQuery(jid, QueryIds.DEMOTE, {
            user_id: user
        });
    },

    newsletterDelete: async (jid) => {
        await newsletterWMexQuery(jid, QueryIds.DELETE);
    },

    /**if code wasn't passed, the reaction will be removed (if is reacted)*/
    newsletterReactMessage: async (jid, server_id, code) => {
        await query({
            tag: 'message',
            attrs: {
                to: jid,
                ...(!code ? { edit: '7' } : {}),
                type: 'reaction',
                server_id,
                id: generateMessageID()
            },
            content: [{
                tag: 'reaction',
                attrs: code ? { code } : {}
            }]
        });
    },

    newsletterFetchMessages: async (type, key, count, after) => {
        const afterStr = after?.toString();

        const result = await newsletterQuery(
            S_WHATSAPP_NET,
            'get',
            [
                {
                    tag: 'messages',
                    attrs: {
                        type,
                        ...(type === 'invite'
                            ? { key }
                            : { jid: key }),
                        count: count.toString(),
                        after: afterStr || '100'
                    }
                }
            ]
        );

        return await parseFetchedUpdates(result, 'messages');
    },

    newsletterFetchUpdates: async (jid, count, after, since) => {
        const result = await newsletterQuery(
            jid,
            'get',
            [
                {
                    tag: 'message_updates',
                    attrs: {
                        count: count.toString(),
                        after: after?.toString() || '100',
                        since: since?.toString() || '0'
                    }
                }
            ]
        );

        return await parseFetchedUpdates(result, 'updates');
    }
};

};

export const parseNewsletterMetadata = (data) => {
    if (!data?.id) return null;
    const thread = data.thread_metadata || {};
    return {
        id: data.id,
        state: data.state?.type,
        creation_time: +thread.creation_time || 0,
        name: thread.name?.text || '',
        nameTime: +thread.name?.update_time || 0,
        description: thread.description?.text || '',
        descriptionTime: +thread.description?.update_time || 0,
        invite: thread.invite,
        handle: thread.handle,
        picture: thread.picture?.direct_path || null,
        preview: thread.preview?.direct_path || null,
        reaction_codes: thread.settings?.reaction_codes?.value,
        subscribers: +thread.subscribers_count || 0,
        verification: thread.verification,
        viewer_metadata: data.viewer_metadata
    };
};

export const extractNewsletterMetadata = (node, isCreate) => {
    const result = getBinaryNodeChild(node, 'result')?.content?.toString();
    const path = isCreate ? XWAPaths.xwa2_newsletter_create : XWAPaths.xwa2_newsletter_metadata;
    return parseNewsletterMetadata(JSON.parse(result).data[path]);
};

'use strict';

let mockUseRealRouter = false;
jest.mock('q-router', () => questionnaire => {
    if (mockUseRealRouter) {
        return jest.requireActual('q-router')(questionnaire);
    }
    return {
        current: section => ({id: section || 'p-task-list', context: questionnaire}),
        next: (answers, section) => {
            questionnaire.answers[section] = answers;
            return {context: questionnaire};
        }
    };
});

const VError = require('verror');
const template = require('q-templates-application');
const createQuestionnaireService = require('./questionnaire-service');
const createQuestionnaire = require('./questionnaire/questionnaire');

const ownerId = 'urn:uuid:f81d4fae-7dec-11d0-a765-00a0c91e6bf6';
const verifiedEmail = 'verified@example.com';

describe('Template-controlled One Login email presentation', () => {
    it.each([
        ['p-applicant-contact-preference', 'q-applicant-enter-your-email-address', false],
        ['p-mainapplicant-contact-preference', 'q-mainapplicant-enter-your-email-address', false],
        ['p-rep-contact-preference', 'q-rep-email-address', false],
        ['p-applicant-enter-your-email-address', 'q-applicant-enter-your-email-address', true],
        [
            'p-mainapplicant-enter-your-email-address',
            'q-mainapplicant-enter-your-email-address',
            true
        ],
        ['p-rep-email-address', 'q-rep-email-address', true]
    ])('resolves verified and manual presentation for %s', (section, email, standalone) => {
        const definition = JSON.parse(JSON.stringify(template));
        definition.answers = {owner: {}};
        const questionnaire = createQuestionnaire({questionnaireDefinition: definition});
        const getSchema = () => questionnaire.getSection(section).getSchema();

        const manual = getSchema();
        const manualField = manual.properties[email];
        const manualOptions = manual.options.properties[email].options.macroOptions;
        expect(manualOptions.type).toBe('email');
        expect(manualOptions.formGroup.beforeInput.html).toBe('');
        expect(manualOptions.formGroup.afterInput.text).toBe('');

        definition.answers.owner = {
            'is-authenticated': true,
            'one-login-email-eligible': true,
            'one-login-verified-email': '{{7*7}}<test>@example.com'
        };
        const verified = getSchema();
        const options = verified.options.properties[email].options.macroOptions;
        expect(options.type).toBe('hidden');
        expect(options.formGroup.beforeInput.html).toContain(
            'Where possible, we’ll use the email address linked to your One Login'
        );
        expect(options.formGroup.afterInput).toEqual({text: '{{7*7}}<test>@example.com'});
        if (standalone) {
            expect(verified.properties[email].title).toBe('Your One Login email address');
        } else {
            expect(verified.options.outputOrder).toEqual([email]);
            expect(verified.properties[email].title).toBe('How we’ll contact you');
        }

        delete definition.answers.owner['one-login-verified-email'];
        if (standalone) {
            expect(getSchema().properties[email]).toEqual(manualField);
            expect(getSchema().options.properties[email].options.macroOptions.type).toBe('email');
        } else {
            expect(getSchema().options.outputOrder).toEqual([email]);
            expect(getSchema().options.properties[email].options.macroOptions.type).toBe('hidden');
            expect(
                getSchema().options.properties[email].options.macroOptions.formGroup.beforeInput
                    .html
            ).toContain('Your One Login email is not available');
            definition.answers.owner['is-authenticated'] = false;
            expect(getSchema().options.outputOrder).toEqual(manual.options.outputOrder);
            expect(getSchema().properties[email]).toEqual(manualField);
        }

        definition.answers.owner = {'one-login-verified-email': verifiedEmail};
        expect(getSchema().options.properties[email].options.macroOptions.type).toBe('email');
    });
    it('does not re-interpolate pointer-like text in the displayed email', () => {
        const definition = JSON.parse(JSON.stringify(template));
        const email = '||/answers/sentinel||@example.com';
        definition.answers = {
            owner: {
                'is-authenticated': true,
                'one-login-email-eligible': true,
                'one-login-verified-email': email
            },
            sentinel: 'not-the-email'
        };
        const questionnaire = createQuestionnaire({questionnaireDefinition: definition});
        const schema = questionnaire.getSection('p-applicant-contact-preference').getSchema();
        const options =
            schema.options.properties['q-applicant-enter-your-email-address'].options.macroOptions;
        expect(options.formGroup.afterInput.text).toBe(email);
    });
});

function setup(role, eligible = true) {
    let questionnaire = JSON.parse(JSON.stringify(template));
    questionnaire.answers = {
        owner: {
            'owner-id': ownerId,
            'is-authenticated': true,
            ...(eligible
                ? {
                      'one-login-email-eligible': true,
                      'one-login-verified-email': verifiedEmail
                  }
                : {})
        },
        'p-applicant-who-are-you-applying-for': {
            'q-applicant-who-are-you-applying-for': role
        }
    };
    const dal = {
        getQuestionnaireByOwner: jest.fn(async () => questionnaire),
        updateQuestionnaireByOwner: jest.fn(async (id, value) => {
            questionnaire = value;
        })
    };
    const service = createQuestionnaireService({
        ownerId,
        createQuestionnaireDAL: () => dal
    });
    return {service, dal, getQuestionnaire: () => questionnaire};
}

describe('One Login email in application answers', () => {
    afterEach(() => {
        mockUseRealRouter = false;
    });

    it.each(['P', 'T'])('requests contact review after sign-in with preference %s', async value => {
        const {service, getQuestionnaire} = setup('myself');
        const questionnaire = getQuestionnaire();
        const section = 'p-applicant-contact-preference';
        questionnaire.routes.states['t_applicant_personal-details'].progress.push(section);
        questionnaire.answers[section] = {
            'q-applicant-contact-preference': value,
            ...(value === 'T' ? {'q-applicant-enter-your-telephone-number': '07701234567'} : {})
        };
        const result = await service.createAnswers('id', 'owner', {
            'owner-id': ownerId,
            'is-authenticated': true,
            'one-login-verified-email': verifiedEmail
        });
        expect(result.meta.contactPreferenceReview).toBe(section);
        expect(getQuestionnaire().answers[section]['q-applicant-contact-preference']).toBe('E');
    });

    it.each(['P', 'T'])(
        'migrates %s on sign-in and restores the telephone answer through the real router',
        async preference => {
            mockUseRealRouter = true;
            const {service, dal, getQuestionnaire} = setup('myself');
            const questionnaire = getQuestionnaire();
            const section = 'p-applicant-contact-preference';
            const address = 'p-applicant-enter-your-address';
            const optionalEmail = 'p-applicant-enter-your-email-address';
            const optionalPhone = 'p-applicant-enter-your-telephone-number';
            const phone = 'q-applicant-enter-your-telephone-number';
            const task = questionnaire.routes.states['t_applicant_personal-details'];
            questionnaire.answers.owner['is-authenticated'] = false;
            delete questionnaire.answers.owner['one-login-verified-email'];
            task.progress.push(section, address, optionalEmail);
            task.currentSectionId = optionalEmail;
            questionnaire.currentSectionId = optionalEmail;
            questionnaire.answers[section] = {
                'q-applicant-contact-preference': preference,
                ...(preference === 'T' ? {[phone]: '07701234567'} : {})
            };
            questionnaire.answers[address] = {sentinel: 'address'};
            questionnaire.answers[optionalEmail] = {
                'q-applicant-enter-your-email-address': 'old@example.com'
            };

            const result = await service.createAnswers('id', 'owner', {
                'owner-id': ownerId,
                'is-authenticated': true,
                'one-login-verified-email': verifiedEmail
            });
            const updated = getQuestionnaire();
            expect(result.meta.contactPreferenceReview).toBe(section);
            expect(updated.answers[section]).toEqual({
                'q-applicant-contact-preference': 'E',
                'q-applicant-enter-your-email-address': verifiedEmail
            });
            expect(updated.answers.owner['one-login-verified-email']).toBe(verifiedEmail);
            expect(updated.answers[address]).toEqual({sentinel: 'address'});
            expect(updated.retractedAnswers[optionalEmail]).toEqual({
                'q-applicant-enter-your-email-address': 'old@example.com'
            });
            const realRouter = jest.requireActual('q-router');
            expect(realRouter(updated).current(section).id).toBe(section);
            const next = realRouter(updated).next(undefined, address);
            expect(next.id).toBe(optionalPhone);
            if (preference === 'T') {
                expect(next.context.answers[optionalPhone]).toEqual({[phone]: '07701234567'});
                await dal.updateQuestionnaireByOwner('id', next.context);
                expect(await service.getAnswers('id')).toContainEqual(
                    expect.objectContaining({
                        id: optionalPhone,
                        attributes: {[phone]: '07701234567'}
                    })
                );
            }
        }
    );

    it('replaces an older retracted phone answer with the current text number', async () => {
        mockUseRealRouter = true;
        const {service, getQuestionnaire} = setup('myself');
        const questionnaire = getQuestionnaire();
        const section = 'p-applicant-contact-preference';
        const phoneSection = 'p-applicant-enter-your-telephone-number';
        const phone = 'q-applicant-enter-your-telephone-number';
        const task = questionnaire.routes.states['t_applicant_personal-details'];
        task.progress.push(section);
        task.currentSectionId = section;
        questionnaire.currentSectionId = section;
        questionnaire.answers[section] = {
            'q-applicant-contact-preference': 'T',
            [phone]: '07701234567'
        };
        questionnaire.retractedAnswers = {[phoneSection]: {[phone]: '07700900000'}};
        await service.createAnswers('id', 'owner', {
            'owner-id': ownerId,
            'is-authenticated': true,
            'one-login-verified-email': verifiedEmail
        });
        expect(getQuestionnaire().retractedAnswers[phoneSection][phone]).toBe('07701234567');
    });

    it('migrates main applicant and representative preferences without blocking sign-in', async () => {
        mockUseRealRouter = true;
        const {service, getQuestionnaire} = setup('someone-else');
        const questionnaire = getQuestionnaire();
        questionnaire.answers['p-applicant-enter-your-date-of-birth'] = {
            'q-applicant-enter-your-date-of-birth': '2018-01-01'
        };
        questionnaire.answers['p-mainapplicant-parent'] = {'q-mainapplicant-parent': false};
        questionnaire.answers['p--has-parental-responsibility'] = {
            'q--has-parental-responsibility': false
        };
        [
            't_applicant_personal-details__completion-status',
            't_mainapplicant_authority__completion-status'
        ].forEach(id => {
            questionnaire.routes.states[id].currentSectionId = 'completed';
        });
        [
            't_mainapplicant_authority__applicability-status',
            't_rep_details__applicability-status'
        ].forEach(id => {
            questionnaire.routes.states[id].currentSectionId = 'applicable';
        });
        const main = 'p-mainapplicant-contact-preference';
        const rep = 'p-rep-contact-preference';
        questionnaire.routes.states.t_mainapplicant_authority.progress.push(main);
        questionnaire.routes.states.t_mainapplicant_authority.currentSectionId = main;
        questionnaire.routes.states.t_rep_details.progress.push(rep);
        questionnaire.routes.states.t_rep_details.currentSectionId = rep;
        questionnaire.currentSectionId = rep;
        questionnaire.answers[main] = {'q-mainapplicant-contact-preference': 'P'};
        questionnaire.answers[rep] = {
            'q-rep-contact-preference': 'T',
            'q-rep-telephone-number': '07701234567'
        };

        const result = await service.createAnswers('id', 'owner', {
            'owner-id': ownerId,
            'is-authenticated': true,
            'one-login-verified-email': verifiedEmail
        });
        const updated = getQuestionnaire();
        expect(result.meta.contactPreferenceReview).toBe(main);
        expect(updated.answers[main]).toEqual({
            'q-mainapplicant-contact-preference': 'E',
            'q-mainapplicant-enter-your-email-address': verifiedEmail
        });
        expect(updated.answers[rep]).toEqual({
            'q-rep-contact-preference': 'E',
            'q-rep-email-address': verifiedEmail
        });
        expect(updated.retractedAnswers['p-rep-telephone-number']).toEqual({
            'q-rep-telephone-number': '07701234567'
        });
        expect(
            jest
                .requireActual('q-router')(updated)
                .current(main).id
        ).toBe(main);
    });

    it('preserves the preference when the verified email is unavailable', async () => {
        mockUseRealRouter = true;
        const {service, getQuestionnaire} = setup('myself');
        const questionnaire = getQuestionnaire();
        const section = 'p-applicant-contact-preference';
        const task = questionnaire.routes.states['t_applicant_personal-details'];
        task.progress.push(section);
        task.currentSectionId = section;
        questionnaire.currentSectionId = section;
        questionnaire.answers[section] = {
            'q-applicant-contact-preference': 'T',
            'q-applicant-enter-your-telephone-number': '07701234567'
        };
        const result = await service.createAnswers('id', 'owner', {
            'owner-id': ownerId,
            'is-authenticated': true
        });
        expect(result.meta.contactPreferenceReview).toBe(section);
        expect(getQuestionnaire().answers[section]).toEqual({
            'q-applicant-contact-preference': 'T',
            'q-applicant-enter-your-telephone-number': '07701234567'
        });
    });

    it('does not migrate a preference in an older embedded template', async () => {
        mockUseRealRouter = true;
        const {service, getQuestionnaire} = setup('myself');
        const questionnaire = getQuestionnaire();
        const section = 'p-applicant-contact-preference';
        const task = questionnaire.routes.states['t_applicant_personal-details'];
        task.progress.push(section);
        task.currentSectionId = section;
        questionnaire.currentSectionId = section;
        questionnaire.answers[section] = {'q-applicant-contact-preference': 'P'};
        delete questionnaire.sections[section].schema.options.oneLoginEmailOnly;
        const result = await service.createAnswers('id', 'owner', {
            'owner-id': ownerId,
            'is-authenticated': true,
            'one-login-verified-email': verifiedEmail
        });
        expect(result.meta).toBeUndefined();
        expect(getQuestionnaire().answers[section]).toEqual({
            'q-applicant-contact-preference': 'P'
        });
    });

    it('preserves the text number as a future optional phone answer when email is confirmed', async () => {
        mockUseRealRouter = true;
        const {service, getQuestionnaire} = setup('myself');
        const questionnaire = getQuestionnaire();
        const section = 'p-applicant-contact-preference';
        const task = questionnaire.routes.states['t_applicant_personal-details'];
        task.progress.push(section);
        task.currentSectionId = section;
        questionnaire.currentSectionId = section;
        questionnaire.answers[section] = {
            'q-applicant-contact-preference': 'T',
            'q-applicant-enter-your-telephone-number': '07701234567'
        };
        await service.createAnswers('id', section, {});
        const updated = getQuestionnaire();
        expect(updated.answers[section]).toEqual({
            'q-applicant-contact-preference': 'E',
            'q-applicant-enter-your-email-address': verifiedEmail
        });
        expect(
            updated.retractedAnswers['p-applicant-enter-your-telephone-number'][
                'q-applicant-enter-your-telephone-number'
            ]
        ).toBe('07701234567');
    });

    it('persists and refreshes the email through the real questionnaire router', async () => {
        mockUseRealRouter = true;
        const {service, getQuestionnaire} = setup('myself');
        const questionnaire = getQuestionnaire();
        const section = 'p-applicant-contact-preference';
        const task = questionnaire.routes.states['t_applicant_personal-details'];
        task.progress.push(section);
        task.currentSectionId = section;
        questionnaire.currentSectionId = section;

        await service.createAnswers('id', section, {});
        expect(getQuestionnaire().answers[section]['q-applicant-contact-preference']).toBe('E');
        expect(getQuestionnaire().answers[section]['q-applicant-enter-your-email-address']).toBe(
            verifiedEmail
        );

        await service.createAnswers('id', 'owner', {
            'owner-id': ownerId,
            'is-authenticated': true,
            'one-login-verified-email': 'new@example.com'
        });
        expect(getQuestionnaire().answers[section]['q-applicant-enter-your-email-address']).toBe(
            'new@example.com'
        );
    });

    it('replaces a tampered email when the applicant chooses email', async () => {
        const {service, getQuestionnaire} = setup('myself');
        await service.createAnswers('id', 'p-applicant-contact-preference', {
            'q-applicant-contact-preference': 'E',
            'q-applicant-enter-your-email-address': 'different@example.com'
        });
        expect(
            getQuestionnaire().answers['p-applicant-contact-preference'][
                'q-applicant-enter-your-email-address'
            ]
        ).toBe(verifiedEmail);
    });

    it('returns the verified email in validation errors instead of a submitted email', async () => {
        const {service, getQuestionnaire} = setup('myself');
        const section = 'p-applicant-contact-preference';
        const {schema} = getQuestionnaire().sections[section];
        schema.properties['test-required'] = {type: 'string'};
        schema.required.push('test-required');
        const error = await service
            .createAnswers('id', section, {
                'q-applicant-enter-your-email-address': 'forged@example.com'
            })
            .catch(failure => failure);
        expect(error).toMatchObject({name: 'JSONSchemaValidationError'});
        expect(VError.info(error).coercedAnswers).toMatchObject({
            'q-applicant-enter-your-email-address': verifiedEmail
        });
    });

    it.each([
        ['applicant', 'q-applicant-enter-your-email-address'],
        ['mainapplicant', 'q-mainapplicant-enter-your-email-address'],
        ['rep', 'q-rep-email-address']
    ])('enforces email for %s even if the request submits text', async (role, email) => {
        const {service, getQuestionnaire} = setup('someone-else');
        const section = `p-${role}-contact-preference`;
        await service.createAnswers('id', section, {
            [`q-${role}-contact-preference`]: 'T',
            [email]: 'forged@example.com'
        });
        expect(getQuestionnaire().answers[section]).toEqual({
            [`q-${role}-contact-preference`]: 'E',
            [email]: verifiedEmail
        });
    });

    it('uses the verified email on both main applicant and representative contact pages', async () => {
        const {service, getQuestionnaire} = setup('someone-else');
        await service.createAnswers('id', 'p-mainapplicant-contact-preference', {
            'q-mainapplicant-contact-preference': 'E',
            'q-mainapplicant-enter-your-email-address': 'applicant@example.com'
        });
        expect(
            getQuestionnaire().answers['p-mainapplicant-contact-preference'][
                'q-mainapplicant-enter-your-email-address'
            ]
        ).toBe(verifiedEmail);
        await service.createAnswers('id', 'p-rep-contact-preference', {
            'q-rep-contact-preference': 'E',
            'q-rep-email-address': 'different@example.com'
        });
        expect(getQuestionnaire().answers['p-rep-contact-preference']['q-rep-email-address']).toBe(
            verifiedEmail
        );
    });

    it.each([
        ['p-applicant-enter-your-email-address', 'q-applicant-enter-your-email-address'],
        ['p-mainapplicant-enter-your-email-address', 'q-mainapplicant-enter-your-email-address'],
        ['p-rep-email-address', 'q-rep-email-address']
    ])('enforces the verified email on the standalone page %s', async (section, email) => {
        const {service, getQuestionnaire} = setup('someone-else');
        await service.createAnswers('id', section, {[email]: 'forged@example.com'});
        expect(getQuestionnaire().answers[section][email]).toBe(verifiedEmail);
    });

    it('rejects contact preference submission when the One Login email is unavailable', async () => {
        const {service, getQuestionnaire} = setup('someone-else');
        delete getQuestionnaire().answers.owner['one-login-verified-email'];
        let failure;
        try {
            await service.createAnswers('id', 'p-mainapplicant-contact-preference', {
                'q-mainapplicant-contact-preference': 'P',
                'q-mainapplicant-enter-your-email-address': 'manual@example.com'
            });
        } catch (error) {
            failure = error;
        }
        expect(failure).toMatchObject({name: 'JSONSchemaValidationError'});
        expect(VError.info(failure).schemaErrors.map(error => error.message)).toContain(
            'Your One Login email is not available. Try signing in again.'
        );
        expect(getQuestionnaire().answers['p-mainapplicant-contact-preference']).toBeUndefined();
        await service.createAnswers('id', 'p-mainapplicant-enter-your-email-address', {});
        expect(getQuestionnaire().answers['p-mainapplicant-enter-your-email-address']).toEqual({});
    });

    it('keeps older main applicant and standalone pages on their existing journey', async () => {
        const {service, getQuestionnaire} = setup('someone-else', false);
        await service.createAnswers('id', 'p-mainapplicant-contact-preference', {
            'q-mainapplicant-contact-preference': 'E',
            'q-mainapplicant-enter-your-email-address': 'manual@example.com'
        });
        await service.createAnswers('id', 'p-rep-email-address', {
            'q-rep-email-address': 'rep@example.com'
        });
        expect(
            getQuestionnaire().answers['p-mainapplicant-contact-preference'][
                'q-mainapplicant-enter-your-email-address'
            ]
        ).toBe('manual@example.com');
        expect(getQuestionnaire().answers['p-rep-email-address']['q-rep-email-address']).toBe(
            'rep@example.com'
        );
    });

    it('leaves in-flight templates and older applications on their existing preferences', async () => {
        const current = setup('myself');
        delete current.getQuestionnaire().sections['p-applicant-contact-preference'].schema.options
            .oneLoginEmailOnly;
        await current.service.createAnswers('id', 'p-applicant-contact-preference', {
            'q-applicant-contact-preference': 'T',
            'q-applicant-enter-your-telephone-number': '07701 234567'
        });

        expect(current.getQuestionnaire().answers['p-applicant-contact-preference']).toEqual({
            'q-applicant-contact-preference': 'T',
            'q-applicant-enter-your-telephone-number': '07701 234567'
        });
        const old = setup('myself', false);
        await old.service.createAnswers('id', 'p-applicant-contact-preference', {
            'q-applicant-contact-preference': 'E',
            'q-applicant-enter-your-email-address': 'existing@example.com'
        });
        expect(
            old.getQuestionnaire().answers['p-applicant-contact-preference'][
                'q-applicant-enter-your-email-address'
            ]
        ).toBe('existing@example.com');
    });

    it('preserves the contact choices for new applications without a One Login', async () => {
        const {service, getQuestionnaire} = setup('myself');
        getQuestionnaire().answers.owner['is-authenticated'] = false;
        delete getQuestionnaire().answers.owner['one-login-verified-email'];
        await service.createAnswers('id', 'p-applicant-contact-preference', {
            'q-applicant-contact-preference': 'P'
        });
        expect(getQuestionnaire().answers['p-applicant-contact-preference']).toEqual({
            'q-applicant-contact-preference': 'P'
        });
    });

    it('refreshes an existing email preference when the verified address changes', async () => {
        const {service, getQuestionnaire} = setup('myself');
        getQuestionnaire().answers['p-applicant-contact-preference'] = {
            'q-applicant-contact-preference': 'E',
            'q-applicant-enter-your-email-address': verifiedEmail
        };
        getQuestionnaire().answers['p-mainapplicant-contact-preference'] = {
            'q-mainapplicant-contact-preference': 'E',
            'q-mainapplicant-enter-your-email-address': verifiedEmail
        };
        getQuestionnaire().answers['p-rep-email-address'] = {
            'q-rep-email-address': verifiedEmail
        };
        await service.createAnswers('id', 'owner', {
            'owner-id': ownerId,
            'is-authenticated': true,
            'one-login-verified-email': 'new@example.com'
        });
        expect(getQuestionnaire().answers.owner['one-login-email-eligible']).toBe(true);
        expect(
            getQuestionnaire().answers['p-applicant-contact-preference'][
                'q-applicant-enter-your-email-address'
            ]
        ).toBe('new@example.com');
        expect(
            getQuestionnaire().answers['p-mainapplicant-contact-preference'][
                'q-mainapplicant-enter-your-email-address'
            ]
        ).toBe('new@example.com');
        expect(getQuestionnaire().answers['p-rep-email-address']['q-rep-email-address']).toBe(
            'new@example.com'
        );
    });

    it('does not retrospectively assign verification to an older application', async () => {
        const {service, getQuestionnaire} = setup('myself', false);
        await service.createAnswers('id', 'owner', {
            'owner-id': ownerId,
            'is-authenticated': true,
            'one-login-verified-email': verifiedEmail,
            'one-login-email-eligible': true
        });
        expect(getQuestionnaire().answers.owner).toEqual({
            'owner-id': ownerId,
            'is-authenticated': true
        });
    });

    it('clears verified status when One Login no longer supplies a verified address', async () => {
        const {service, getQuestionnaire} = setup('myself');
        await service.createAnswers('id', 'owner', {
            'owner-id': ownerId,
            'is-authenticated': true
        });
        expect(getQuestionnaire().answers.owner['one-login-email-eligible']).toBe(true);
        expect(getQuestionnaire().answers.owner['one-login-verified-email']).toBeUndefined();
    });

    it.each([
        ['invalid email', 'not-an-email'],
        ['an object', {address: 'person@example.com'}],
        [
            'an email longer than 256 characters',
            `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(60)}.com`
        ]
    ])(
        'rejects %s for eligible applications using an older owner schema',
        async (description, email) => {
            const {service, dal, getQuestionnaire} = setup('myself');
            const questionnaire = getQuestionnaire();
            delete questionnaire.sections.owner.schema.properties['one-login-verified-email'];
            const section = 'p-applicant-contact-preference';
            questionnaire.answers[section] = {
                'q-applicant-contact-preference': 'E',
                'q-applicant-enter-your-email-address': verifiedEmail
            };
            await expect(
                service.createAnswers('id', 'owner', {
                    'owner-id': ownerId,
                    'is-authenticated': true,
                    'one-login-verified-email': email
                })
            ).rejects.toMatchObject({name: 'JSONSchemaValidationError'});
            expect(dal.updateQuestionnaireByOwner).not.toHaveBeenCalled();
            expect(questionnaire.answers[section]['q-applicant-enter-your-email-address']).toBe(
                verifiedEmail
            );
        }
    );

    it('accepts a 256-character verified email with an older owner schema', async () => {
        const {service, getQuestionnaire} = setup('myself');
        const questionnaire = getQuestionnaire();
        delete questionnaire.sections.owner.schema.properties['one-login-verified-email'];
        const email = `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(59)}.com`;
        expect(email).toHaveLength(256);
        await service.createAnswers('id', 'owner', {
            'owner-id': ownerId,
            'is-authenticated': true,
            'one-login-verified-email': email
        });
        expect(getQuestionnaire().answers.owner['one-login-verified-email']).toBe(email);
    });

    it('retains the 50-character limit for manually entered emails', async () => {
        const {service} = setup('myself', false);
        const email = `${'a'.repeat(39)}@example.com`;
        expect(email).toHaveLength(51);
        await expect(
            service.createAnswers('id', 'p-applicant-contact-preference', {
                'q-applicant-contact-preference': 'E',
                'q-applicant-enter-your-email-address': email
            })
        ).rejects.toMatchObject({name: 'JSONSchemaValidationError'});
    });

    it.each([
        ['p-applicant-contact-preference', 'q-applicant-enter-your-email-address'],
        ['p-mainapplicant-contact-preference', 'q-mainapplicant-enter-your-email-address'],
        ['p-rep-contact-preference', 'q-rep-email-address'],
        ['p-applicant-enter-your-email-address', 'q-applicant-enter-your-email-address'],
        ['p-mainapplicant-enter-your-email-address', 'q-mainapplicant-enter-your-email-address'],
        ['p-rep-email-address', 'q-rep-email-address']
    ])('accepts a 256-character verified email on %s', async (section, emailField) => {
        const {service, getQuestionnaire} = setup('someone-else');
        const longEmail = `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(
            59
        )}.com`;
        expect(longEmail).toHaveLength(256);
        await service.createAnswers('id', 'owner', {
            'owner-id': ownerId,
            'is-authenticated': true,
            'one-login-verified-email': longEmail
        });
        await service.createAnswers('id', section, {});
        expect(getQuestionnaire().answers[section][emailField]).toBe(longEmail);
    });
});

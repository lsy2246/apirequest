import { randomUUID } from 'crypto';
import { HoppRESTRequest } from '@apirequest/data';

const generateRefId = () => `${Date.now().toString(36)}_${randomUUID()}`;

export const mockServerCollRequestExample = (
  collectionName: string = 'APIRequest API Mock example',
) => {
  const baseEnv = '<<mockUrl>>';
  return [
    {

      name: collectionName,
      folders: [],
      requests: HoppRESTRequest.array().parse([
        {
          _ref_id: `req_${generateRefId()}`,
          name: 'addPet',
          method: 'POST',
          endpoint: baseEnv + '/v2/pet',
          params: [],
          headers: [],
          body: {
            contentType: 'application/json',
            body: '{\n\t"id": 1,\n\t"category": {\n\t\t"id": 1,\n\t\t"name": "string"\n\t},\n\t"name": "doggie",\n\t"photoUrls": [\n\t\t"string"\n\t],\n\t"tags": [],\n\t"status": "available"\n}',
          },
          description: null,
          preRequestScript: '',
          testScript: '',
          requestVariables: [],
          responses: {
            'Invalid input': {
              name: 'Invalid input',
              status: 'Method Not Allowed',
              code: 405,
              headers: [
                {
                  key: 'content-type',
                  value: 'application/json',
                  description: '',
                  active: true,
                },
              ],
              body: '',
              originalRequest: {
                name: 'addPet',
                body: {
                  contentType: 'application/json',
                  body: '{\n\t"id": 1,\n\t"category": {\n\t\t"id": 1,\n\t\t"name": "string"\n\t},\n\t"name": "doggie",\n\t"photoUrls": [\n\t\t"string"\n\t],\n\t"tags": [],\n\t"status": "available"\n}',
                },
                endpoint: baseEnv + '/v2/pet',
                params: [],
                headers: [],
                method: 'POST',
                requestVariables: [],
              },
            },
          },
        },
        {
          _ref_id: `req_${generateRefId()}`,
          name: 'updatePet',
          method: 'PUT',
          endpoint: baseEnv + '/v2/pet',
          params: [],
          headers: [],
          body: {
            contentType: 'application/json',
            body: '{\n\t"id": 1,\n\t"category": {\n\t\t"id": 1,\n\t\t"name": "string"\n\t},\n\t"name": "doggie",\n\t"photoUrls": [\n\t\t"string"\n\t],\n\t"tags": [],\n\t"status": "available"\n}',
          },
          description: null,
          preRequestScript: '',
          testScript: '',
          requestVariables: [],
          responses: {
            'Invalid ID supplied': {
              name: 'Invalid ID supplied',
              status: 'Bad Request',
              code: 400,
              headers: [
                {
                  key: 'content-type',
                  value: 'application/json',
                  description: '',
                  active: true,
                },
              ],
              body: '',
              originalRequest: {
                name: 'updatePet',
                body: {
                  contentType: 'application/json',
                  body: '{\n\t"id": 1,\n\t"category": {\n\t\t"id": 1,\n\t\t"name": "string"\n\t},\n\t"name": "doggie",\n\t"photoUrls": [\n\t\t"string"\n\t],\n\t"tags": [],\n\t"status": "available"\n}',
                },
                endpoint: baseEnv + '/v2/pet',
                params: [],
                headers: [],
                method: 'PUT',
                requestVariables: [],
              },
            },
            'Pet not found': {
              name: 'Pet not found',
              status: 'Not Found',
              code: 404,
              headers: [
                {
                  key: 'content-type',
                  value: 'application/json',
                  description: '',
                  active: true,
                },
              ],
              body: '',
              originalRequest: {
                name: 'updatePet',
                body: {
                  contentType: 'application/json',
                  body: '{\n\t"id": 1,\n\t"category": {\n\t\t"id": 1,\n\t\t"name": "string"\n\t},\n\t"name": "doggie",\n\t"photoUrls": [\n\t\t"string"\n\t],\n\t"tags": [],\n\t"status": "available"\n}',
                },
                endpoint: baseEnv + '/v2/pet',
                params: [],
                headers: [],
                method: 'PUT',
                requestVariables: [],
              },
            },
            'Validation exception': {
              name: 'Validation exception',
              status: 'Method Not Allowed',
              code: 405,
              headers: [
                {
                  key: 'content-type',
                  value: 'application/json',
                  description: '',
                  active: true,
                },
              ],
              body: '',
              originalRequest: {
                name: 'updatePet',
                body: {
                  contentType: 'application/json',
                  body: '{\n\t"id": 1,\n\t"category": {\n\t\t"id": 1,\n\t\t"name": "string"\n\t},\n\t"name": "doggie",\n\t"photoUrls": [\n\t\t"string"\n\t],\n\t"tags": [],\n\t"status": "available"\n}',
                },
                endpoint: baseEnv + '/v2/pet',
                params: [],
                headers: [],
                method: 'PUT',
                requestVariables: [],
              },
            },
          },
        },
        {
          _ref_id: `req_${generateRefId()}`,
          name: 'findPetsByStatus',
          method: 'GET',
          endpoint: baseEnv + '/v2/pet/findByStatus',
          params: [
            {
              key: 'status',
              value: '',
              active: true,
              description:
                'Status values that need to be considered for filter',
            },
          ],
          headers: [],
          body: {
            contentType: null,
            body: null,
          },
          description: null,
          preRequestScript: '',
          testScript: '',
          requestVariables: [],
          responses: {
            'successful operation': {
              name: 'successful operation',
              status: 'OK',
              code: 200,
              headers: [
                {
                  key: 'content-type',
                  value: 'application/json',
                  description: '',
                  active: true,
                },
              ],
              body: '',
              originalRequest: {
                name: 'findPetsByStatus',
                body: {
                  contentType: null,
                  body: null,
                },
                endpoint: 'petstore.swagger.io/v2/pet/findByStatus',
                params: [
                  {
                    key: 'status',
                    value: '',
                    active: true,
                    description:
                      'Status values that need to be considered for filter',
                  },
                ],
                headers: [],
                method: 'GET',
                requestVariables: [],
              },
            },
            'Invalid status value': {
              name: 'Invalid status value',
              status: 'Bad Request',
              code: 400,
              headers: [
                {
                  key: 'content-type',
                  value: 'application/json',
                  description: '',
                  active: true,
                },
              ],
              body: '',
              originalRequest: {
                name: 'findPetsByStatus',
                body: {
                  contentType: null,
                  body: null,
                },
                endpoint: 'petstore.swagger.io/v2/pet/findByStatus',
                params: [
                  {
                    key: 'status',
                    value: '',
                    active: true,
                    description:
                      'Status values that need to be considered for filter',
                  },
                ],
                headers: [],
                method: 'GET',
                requestVariables: [],
              },
            },
          },
        },
        {
          _ref_id: `req_${generateRefId()}`,
          name: 'getPetById',
          method: 'GET',
          endpoint: baseEnv + '/v2/pet/<<petId>>',
          params: [],
          headers: [],
          body: {
            contentType: null,
            body: null,
          },
          description: null,
          preRequestScript: '',
          testScript: '',
          requestVariables: [
            {
              key: 'petId',
              value: '',
              active: true,
            },
          ],
          responses: {
            'successful operation': {
              name: 'successful operation',
              status: 'OK',
              code: 200,
              headers: [
                {
                  key: 'content-type',
                  value: 'application/json',
                  description: '',
                  active: true,
                },
              ],
              body: '',
              originalRequest: {
                name: 'getPetById',
                body: {
                  contentType: null,
                  body: null,
                },
                endpoint: 'petstore.swagger.io/v2/pet/<<petId>>',
                params: [],
                headers: [],
                method: 'GET',
                requestVariables: [
                  {
                    key: 'petId',
                    value: '',
                    active: true,
                  },
                ],
              },
            },
            'Invalid ID supplied': {
              name: 'Invalid ID supplied',
              status: 'Bad Request',
              code: 400,
              headers: [
                {
                  key: 'content-type',
                  value: 'application/json',
                  description: '',
                  active: true,
                },
              ],
              body: '',
              originalRequest: {
                name: 'getPetById',
                body: {
                  contentType: null,
                  body: null,
                },
                endpoint: 'petstore.swagger.io/v2/pet/<<petId>>',
                params: [],
                headers: [],
                method: 'GET',
                requestVariables: [
                  {
                    key: 'petId',
                    value: '',
                    active: true,
                  },
                ],
              },
            },
            'Pet not found': {
              name: 'Pet not found',
              status: 'Not Found',
              code: 404,
              headers: [
                {
                  key: 'content-type',
                  value: 'application/json',
                  description: '',
                  active: true,
                },
              ],
              body: '',
              originalRequest: {
                name: 'getPetById',
                body: {
                  contentType: null,
                  body: null,
                },
                endpoint: 'petstore.swagger.io/v2/pet/<<petId>>',
                params: [],
                headers: [],
                method: 'GET',
                requestVariables: [
                  {
                    key: 'petId',
                    value: '',
                    active: true,
                  },
                ],
              },
            },
          },
        },
        {
          _ref_id: `req_${generateRefId()}`,
          name: 'updatePetWithForm',
          method: 'POST',
          endpoint: baseEnv + '/v2/pet/<<petId>>',
          params: [],
          headers: [],
          body: {
            contentType: 'application/x-www-form-urlencoded',
            body: 'name: \nstatus: ',
          },
          description: null,
          preRequestScript: '',
          testScript: '',
          requestVariables: [
            {
              key: 'petId',
              value: '',
              active: true,
            },
          ],
          responses: {
            'Invalid input': {
              name: 'Invalid input',
              status: 'Method Not Allowed',
              code: 405,
              headers: [
                {
                  key: 'content-type',
                  value: 'application/json',
                  description: '',
                  active: true,
                },
              ],
              body: '',
              originalRequest: {
                name: 'updatePetWithForm',
                body: {
                  contentType: 'application/x-www-form-urlencoded',
                  body: 'name: \nstatus: ',
                },
                endpoint: 'petstore.swagger.io/v2/pet/<<petId>>',
                params: [],
                headers: [],
                method: 'POST',
                requestVariables: [
                  {
                    key: 'petId',
                    value: '',
                    active: true,
                  },
                ],
              },
            },
          },
        },
        {
          _ref_id: `req_${generateRefId()}`,
          name: 'deletePet',
          method: 'DELETE',
          endpoint: baseEnv + '/v2/pet/<<petId>>',
          params: [],
          headers: [
            {
              key: 'api_key',
              value: '',
              active: true,
              description: '',
            },
          ],
          body: {
            contentType: null,
            body: null,
          },
          description: null,
          preRequestScript: '',
          testScript: '',
          requestVariables: [
            {
              key: 'petId',
              value: '',
              active: true,
            },
          ],
          responses: {
            'Invalid ID supplied': {
              name: 'Invalid ID supplied',
              status: 'Bad Request',
              code: 400,
              headers: [
                {
                  key: 'content-type',
                  value: 'application/json',
                  description: '',
                  active: true,
                },
              ],
              body: '',
              originalRequest: {
                name: 'deletePet',
                body: {
                  contentType: null,
                  body: null,
                },
                endpoint: 'petstore.swagger.io/v2/pet/<<petId>>',
                params: [],
                headers: [
                  {
                    key: 'api_key',
                    value: '',
                    active: true,
                    description: '',
                  },
                ],
                method: 'DELETE',
                requestVariables: [
                  {
                    key: 'petId',
                    value: '',
                    active: true,
                  },
                ],
              },
            },
            'Pet not found': {
              name: 'Pet not found',
              status: 'Not Found',
              code: 404,
              headers: [
                {
                  key: 'content-type',
                  value: 'application/json',
                  description: '',
                  active: true,
                },
              ],
              body: '',
              originalRequest: {
                name: 'deletePet',
                body: {
                  contentType: null,
                  body: null,
                },
                endpoint: 'petstore.swagger.io/v2/pet/<<petId>>',
                params: [],
                headers: [
                  {
                    key: 'api_key',
                    value: '',
                    active: true,
                    description: '',
                  },
                ],
                method: 'DELETE',
                requestVariables: [
                  {
                    key: 'petId',
                    value: '',
                    active: true,
                  },
                ],
              },
            },
          },
        },
      ]),
      data: {
        auth: {
          authType: 'inherit',
          authActive: true,
        },
        headers: [],
        _ref_id: `coll_${generateRefId()}`,
      },
    },
  ];
};
